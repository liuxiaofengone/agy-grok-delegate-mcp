import { spawn as spawnDefault } from "node:child_process";
import { existsSync } from "node:fs";
import { open, readdir, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  isTerminalJobStatus,
  jobIdSchema,
  publicJobSnapshot,
  startInputSchema,
} from "./job-contract.js";
import {
  canonicalDelegateRequest,
  claimClientRequest,
  claimSessionLock,
  removeClientRequestIndexesForJob,
  releaseSessionLock,
  withClientRequestIndexLock,
} from "./job-locks.js";
import { resolveJobRoot } from "./job-paths.js";
import {
  appendJobEvent,
  claimJobSpawn,
  createJob,
  jobDirectory,
  readJobResult,
  readJobState,
  updateJobState,
  writeJobCancelRequest,
  writeJobResultOnce,
} from "./job-store.js";
import { DEFAULT_HARD_CAP_MS } from "./session-supervisor.js";

/**
 * Resolve the durable job-runner entrypoint beside the current module.
 * Source runs use job-runner.js; bundled plugins ship job-runner.mjs.
 *
 * @param {string} [metaUrl]
 * @param {(p: string) => boolean} [existsFn]
 * @returns {string}
 */
export function resolveRunnerPath(metaUrl = import.meta.url, existsFn = existsSync) {
  for (const filename of ["./job-runner.js", "./job-runner.mjs"]) {
    const candidate = fileURLToPath(new URL(filename, metaUrl));
    if (existsFn(candidate)) return candidate;
  }
  const err = /** @type {Error & { reason: string }} */ (
    new Error("durable job-runner entrypoint was not found beside job-tools/server")
  );
  err.reason = "runner-not-found";
  throw err;
}

const HEARTBEAT_STALE_MS = 30_000;

/** @param {unknown} error */
function reasonOf(error) {
  return /** @type {any} */ (error)?.reason || "start-failed";
}

/**
 * @param {string} root
 * @param {string} jobId
 * @param {{ reason: string, message: string, holderJobId?: string }} failure
 * @param {() => string} now
 */
async function failQueuedJob(root, jobId, failure, now) {
  const finishedAt = now();
  const result = {
    status: "failed",
    jobId,
    reason: failure.reason,
    message: failure.message,
    holderJobId: failure.holderJobId,
    sessionId: null,
    localTermination: "not-started",
    remoteTermination: "not-applicable",
    finishedAt,
  };
  await writeJobResultOnce(root, jobId, result);
  await updateJobState(root, jobId, (state) => ({
    ...state,
    status: "failed",
    phase: "failed",
    finishedAt,
    heartbeatAt: null,
    localTermination: "not-started",
    remoteTermination: "not-applicable",
    errorSummary: { reason: failure.reason, message: failure.message },
  }), { now });
  await appendJobEvent(root, jobId, {
    type: "job-failed",
    at: finishedAt,
    reason: failure.reason,
  }, { now });
  return {
    ok: false,
    jobId,
    reason: failure.reason,
    message: failure.message,
    holderJobId: failure.holderJobId,
  };
}

/**
 * @param {{
 *   root?: string,
 *   args: Record<string, any>,
 *   spawn?: typeof spawnDefault,
 *   now?: () => string,
 * }} options
 */
export async function startPersistentJob(options) {
  const root = options.root || resolveJobRoot();
  const now = options.now ?? (() => new Date().toISOString());
  const args = startInputSchema.parse(options.args);
  const request = canonicalDelegateRequest({
    ...args,
    executionBudget: {
      maxRuntimeMs: DEFAULT_HARD_CAP_MS,
      ...(args.executionBudget ?? {}),
    },
  });
  const clientRequestId = args.clientRequestId;
  let sessionLockAcquired = false;

  let created;
  if (clientRequestId) {
    created = await claimClientRequest({
      root,
      clientRequestId,
      request,
      now,
    });
  } else {
    created = {
      created: true,
      job: await createJob({ root, request, now }),
    };
  }
  const initialJob = created.job;
  if (isTerminalJobStatus(initialJob.status)) {
    return {
      ok: initialJob.status === "succeeded",
      job: publicJobSnapshot(initialJob),
      ...(initialJob.errorSummary || {}),
    };
  }

  if (request.resumeSessionId) {
    try {
      await claimSessionLock({
        root,
        sessionId: request.resumeSessionId,
        jobId: initialJob.jobId,
        now,
      });
      sessionLockAcquired = true;
      await updateJobState(root, initialJob.jobId, (state) => ({
        ...state,
        sessionId: request.resumeSessionId,
        phase: "session-locked",
      }), { now });
    } catch (error) {
      return failQueuedJob(root, initialJob.jobId, {
        reason: reasonOf(error),
        message: String(error?.message || error),
        holderJobId: error?.jobId,
      }, now);
    }
  }

  const spawnClaim = await claimJobSpawn(root, initialJob.jobId, { now });
  if (!spawnClaim.claimed) {
    return { ok: true, job: publicJobSnapshot(spawnClaim.state) };
  }

  const runnerLog = path.join(jobDirectory(root, initialJob.jobId), "runner.stderr.log");
  let logHandle;
  try {
    const runnerPath = resolveRunnerPath();
    logHandle = await open(runnerLog, "a", 0o600);
    const spawnRunner = options.spawn || spawnDefault;
    const child = spawnRunner(
      process.execPath,
      [runnerPath, root, initialJob.jobId],
      {
        shell: false,
        detached: true,
        windowsHide: true,
        stdio: ["ignore", logHandle.fd, logHandle.fd],
      }
    );
    if (!child?.pid) {
      throw Object.assign(new Error("runner spawn returned no pid"), { reason: "spawn-failed" });
    }
    child.once?.("error", (error) => {
      void failQueuedJob(root, initialJob.jobId, {
        reason: "spawn-failed",
        message: String(error?.message || error),
      }, now).catch(() => {});
    });
    child.unref?.();
    const spawnedAt = now();
    await updateJobState(root, initialJob.jobId, (state) => ({
      ...state,
      status: state.status === "queued" ? "starting" : state.status,
      phase: state.status === "queued" ? "runner-spawned" : state.phase,
      startedAt: state.startedAt || spawnedAt,
      heartbeatAt: state.heartbeatAt || spawnedAt,
      runnerPid: child.pid,
      runnerSpawnedAt: spawnedAt,
    }), { now });
    await appendJobEvent(root, initialJob.jobId, {
      type: "runner-spawned",
      at: spawnedAt,
      pid: child.pid,
    }, { now });
    return { ok: true, job: publicJobSnapshot(initialJob) };
  } catch (error) {
    if (sessionLockAcquired && request.resumeSessionId) {
      await releaseSessionLock(root, request.resumeSessionId, initialJob.jobId);
    }
    return failQueuedJob(root, initialJob.jobId, {
      reason: reasonOf(error) === "start-failed" ? "spawn-failed" : reasonOf(error),
      message: String(error?.message || error),
    }, now);
  } finally {
    await logHandle?.close().catch(() => {});
  }
}

/**
 * List persisted jobs without exposing task briefs, environment, or transcripts.
 * @param {{ root: string, includeArchived?: boolean, limit?: number }} options
 */
export async function listPersistentJobs(options) {
  const root = options.root || resolveJobRoot();
  const includeArchived = options.includeArchived ?? false;
  const limit = Math.max(1, Math.min(100, Math.trunc(options.limit ?? 50)));
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") {
      return { jobs: [], total: 0, limit, hasMore: false };
    }
    throw error;
  }

  const jobs = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !jobIdSchema.safeParse(entry.name).success) continue;
    let state;
    try {
      state = await readJobState(root, entry.name);
    } catch (error) {
      if (error?.reason === "job-not-found") continue;
      throw error;
    }
    if (!includeArchived && state.archivedAt) continue;
    jobs.push(publicJobSnapshot(state));
  }
  jobs.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return {
    jobs: jobs.slice(0, limit),
    total: jobs.length,
    limit,
    hasMore: jobs.length > limit,
  };
}

/** Archive terminal evidence in place; no job files are moved or deleted. */
export async function archivePersistentJob(options) {
  const root = options.root || resolveJobRoot();
  const jobId = jobIdSchema.parse(options.jobId);
  const now = options.now ?? (() => new Date().toISOString());
  return withClientRequestIndexLock(root, async () => {
    const current = await readJobState(root, jobId);
    if (current.archivedAt) return publicJobSnapshot(current);
    const updated = await updateJobState(root, jobId, (state) => {
      if (state.purging) {
        throw Object.assign(new Error("job purge is already in progress"), { reason: "job-purge-in-progress" });
      }
      if (!isTerminalJobStatus(state.status)) {
        throw Object.assign(new Error("only terminal jobs can be archived"), { reason: "job-not-terminal" });
      }
      return {
        ...state,
        archivedAt: now(),
        continuesAfterHostExit: true,
      };
    }, { now });
    return publicJobSnapshot(updated);
  });
}

/** Permanently remove one terminal job after explicit confirmation and process checks. */
export async function purgePersistentJob(options) {
  const root = options.root || resolveJobRoot();
  const jobId = jobIdSchema.parse(options.jobId);
  if (options.confirm !== true) {
    throw Object.assign(new Error("purge requires confirm: true"), { reason: "confirmation-required" });
  }
  const isPidAlive = options.isPidAlive ?? processIsAlive;

  return withClientRequestIndexLock(root, async () => {
    const directory = jobDirectory(root, jobId);
    const marked = await updateJobState(root, jobId, (current) => {
      if (!isTerminalJobStatus(current.status)) {
        throw Object.assign(new Error("only terminal jobs can be purged"), { reason: "job-not-terminal" });
      }
      if (current.runnerPid && isPidAlive(current.runnerPid)) {
        throw Object.assign(new Error(`runner process ${current.runnerPid} is still alive`), { reason: "job-runner-alive" });
      }
      // A previous host may have exited after persisting this marker. The cleanup below is
      // idempotent and the shared index lock prevents two purge operations from overlapping.
      if (current.purging) return current;
      return { ...current, purging: true };
    });
    try {
      await removeClientRequestIndexesForJob(root, jobId, marked.clientRequestId);
      if (marked.sessionId) await releaseSessionLock(root, marked.sessionId, jobId);
      await rm(directory, { recursive: true, force: false });
      return { jobId, purged: true };
    } catch (error) {
      await updateJobState(root, jobId, (current) => ({ ...current, purging: false })).catch(() => {});
      throw error;
    }
  });
}

/** @param {number} pid */
function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === "EPERM";
  }
}

/**
 * @param {{
 *   root: string,
 *   jobId: string,
 *   now?: () => string,
 *   nowMs?: number,
 *   isPidAlive?: (pid: number) => boolean,
 * }} options
 * @returns {Promise<Record<string, any>>}
 */
export async function getJobStatus(options) {
  const state = await readJobState(options.root, options.jobId);
  const nowMs = options.nowMs ?? Date.now();
  const lastEvidence = Date.parse(state.heartbeatAt || state.updatedAt || state.createdAt);
  let health = "ok";
  if (isTerminalJobStatus(state.status)) health = "terminal";
  else if (!Number.isFinite(lastEvidence) || nowMs - lastEvidence > HEARTBEAT_STALE_MS) {
    health = "stale";
  }
  return { ...publicJobSnapshot(state), health };
}

/**
 * Poll only the persisted revision. A timeout is a normal observation and never writes state,
 * sends a prompt, or changes a session.
 *
 * @param {{
 *   root: string,
 *   jobId: string,
 *   afterRevision?: number,
 *   timeoutMs: number,
 *   pollMs?: number,
 *   now?: () => string,
 *   nowMs?: () => number,
 *   isPidAlive?: (pid: number) => boolean,
 * }} options
 */
export async function waitForJob(options) {
  const nowMs = options.nowMs ?? Date.now;
  const pollMs = options.pollMs ?? 50;
  const deadline = nowMs() + options.timeoutMs;
  while (true) {
    const job = await getJobStatus({
      root: options.root,
      jobId: options.jobId,
      now: options.now,
      nowMs: nowMs(),
      isPidAlive: options.isPidAlive,
    });
    const changed = options.afterRevision === undefined
      || job.revision > options.afterRevision
      || isTerminalJobStatus(job.status);
    if (changed) return { job, changed: true, timedOut: false };
    const remaining = deadline - nowMs();
    if (remaining <= 0) return { job, changed: false, timedOut: true };
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, remaining)));
  }
}

/**
 * @param {{ root: string, jobId: string, now?: string, nowMs?: number }} options
 */
export async function getJobResult(options) {
  const job = await getJobStatus({
    root: options.root,
    jobId: options.jobId,
    nowMs: options.nowMs,
  });
  if (!isTerminalJobStatus(job.status)) {
    return {
      ready: false,
      status: "not-ready",
      job,
    };
  }
  const value = await readJobResult(options.root, options.jobId);
  return {
    ready: true,
    status: value.status || job.status,
    value,
  };
}

/**
 * Persist a cancellation request for a durable job. The runner owns the ACP cancel and process
 * stop; this short server call is safe to repeat and returns the current lifecycle snapshot.
 *
 * @param {{ root: string, jobId: string, force?: boolean, now?: () => string }} options
 */
export async function cancelPersistentJob(options) {
  const jobId = jobIdSchema.parse(options.jobId);
  const cancellation = await writeJobCancelRequest(options.root, jobId, {
    force: options.force,
    now: options.now,
  });
  const state = cancellation.state;
  return {
    jobId,
    sessionId: state.sessionId ?? null,
    status: state.status,
    cancelRequested: Boolean(state.cancelRequested),
    localTermination: state.localTermination ?? "unknown",
    remoteTermination: state.remoteTermination ?? "unknown",
  };
}
