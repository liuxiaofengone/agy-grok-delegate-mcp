import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimClientRequest, claimSessionLock } from "../src/job-locks.js";
import { createJob, jobDirectory, updateJobState } from "../src/job-store.js";
import {
  archivePersistentJob,
  listPersistentJobs,
  purgePersistentJob,
} from "../src/job-tools.js";

async function makeRoot(t) {
  const root = await mkdtemp(join(tmpdir(), "cursor-delegate-management-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function terminalJob(root, request = { spec: "work", workspace: root }) {
  const job = await createJob({ root, request });
  await updateJobState(root, job.jobId, (state) => ({
    ...state,
    status: "succeeded",
    phase: "succeeded",
    finishedAt: "2026-11-09T00:00:01.000Z",
  }));
  return job;
}

test("jobs lists active jobs first and hides archived jobs by default", async (t) => {
  const root = await makeRoot(t);
  const archived = await terminalJob(root);
  await archivePersistentJob({ root, jobId: archived.jobId });
  const active = await createJob({ root, request: { spec: "active", workspace: root } });

  const visible = await listPersistentJobs({ root });
  assert.deepEqual(visible.jobs.map((job) => job.jobId), [active.jobId]);
  const all = await listPersistentJobs({ root, includeArchived: true });
  assert.equal(all.jobs.length, 2);
  assert.equal(all.jobs.find((job) => job.jobId === archived.jobId).archivedAt !== null, true);
});

test("archive accepts only terminal jobs and retains their evidence", async (t) => {
  const root = await makeRoot(t);
  const active = await createJob({ root, request: { spec: "active", workspace: root } });
  await assert.rejects(archivePersistentJob({ root, jobId: active.jobId }),
    (error) => error?.reason === "job-not-terminal");

  const completed = await terminalJob(root);
  const archived = await archivePersistentJob({ root, jobId: completed.jobId });
  assert.ok(archived.archivedAt);
  assert.equal((await stat(join(jobDirectory(root, completed.jobId), "state.json"))).isFile(), true);
  assert.deepEqual(await archivePersistentJob({ root, jobId: completed.jobId }), archived);
});

test("purge requires confirmation and refuses a live runner", async (t) => {
  const root = await makeRoot(t);
  const live = await terminalJob(root);
  await updateJobState(root, live.jobId, (state) => ({ ...state, runnerPid: 1234 }));
  await assert.rejects(purgePersistentJob({ root, jobId: live.jobId, confirm: true, isPidAlive: () => true }),
    (error) => error?.reason === "job-runner-alive");
  await assert.rejects(purgePersistentJob({ root, jobId: live.jobId, confirm: false }),
    (error) => error?.reason === "confirmation-required");
});

test("purge removes terminal job evidence and its idempotency and session indexes", async (t) => {
  const root = await makeRoot(t);
  const request = {
    spec: "purge me",
    workspace: root,
    model: "composer-2.5",
    clientRequestId: "purge-idempotency",
    resumeSessionId: "purge-session",
  };
  const claimed = await claimClientRequest({
    root,
    clientRequestId: request.clientRequestId,
    request,
  });
  await claimSessionLock({ root, sessionId: request.resumeSessionId, jobId: claimed.job.jobId });
  await updateJobState(root, claimed.job.jobId, (state) => ({
    ...state,
    sessionId: request.resumeSessionId,
    status: "succeeded",
    finishedAt: "2026-11-09T00:00:01.000Z",
  }));

  const outcome = await purgePersistentJob({ root, jobId: claimed.job.jobId, confirm: true, isPidAlive: () => false });
  assert.equal(outcome.purged, true);
  await assert.rejects(stat(jobDirectory(root, claimed.job.jobId)), (error) => error?.code === "ENOENT");
  await assert.rejects(readFile(claimed.indexPath), (error) => error?.code === "ENOENT");
  assert.deepEqual((await listPersistentJobs({ root, includeArchived: true })).jobs, []);
  const reclaimed = await claimClientRequest({
    root,
    clientRequestId: request.clientRequestId,
    request,
  });
  assert.equal(reclaimed.created, true);
  assert.notEqual(reclaimed.job.jobId, claimed.job.jobId);
  const next = await createJob({ root, request: { spec: "resume after purge", workspace: root } });
  const lock = await claimSessionLock({ root, sessionId: request.resumeSessionId, jobId: next.jobId });
  assert.equal(lock.jobId, next.jobId);
});

test("purge rejects non-terminal jobs", async (t) => {
  const root = await makeRoot(t);
  const active = await createJob({ root, request: { spec: "active", workspace: root } });
  await assert.rejects(purgePersistentJob({ root, jobId: active.jobId, confirm: true }),
    (error) => error?.reason === "job-not-terminal");
});

test("purge resumes cleanup after a previous process persisted the purging marker", async (t) => {
  const root = await makeRoot(t);
  const completed = await terminalJob(root);
  await updateJobState(root, completed.jobId, (state) => ({ ...state, purging: true }));

  const outcome = await purgePersistentJob({
    root,
    jobId: completed.jobId,
    confirm: true,
    isPidAlive: () => false,
  });

  assert.deepEqual(outcome, { jobId: completed.jobId, purged: true });
  await assert.rejects(stat(jobDirectory(root, completed.jobId)), (error) => error?.code === "ENOENT");
});
