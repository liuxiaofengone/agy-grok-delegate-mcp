import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectLifecycleServer, payload, waitForTerminal } from './fixtures/async-lifecycle-client.mjs';

test('a persisted runtime budget survives an MCP restart and preserves its failure evidence', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cursor-budget-wire-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = join(root, 'acp.ndjson');
  const first = await connectLifecycleServer(root, log, { durationMs: 4000 });
  const started = payload(await first.client.callTool({ name: 'start', arguments: {
    workspace: root, spec: 'harmless timer', model: 'composer-2.5', clientRequestId: 'budget-once', executionBudget: { maxRuntimeMs: 300 },
  } }));
  await first.client.close();
  const second = await connectLifecycleServer(root, log);
  try {
    const terminal = await waitForTerminal(second.client, started.jobId);
    assert.equal(terminal.job.status, 'failed');
    assert.equal(terminal.job.errorSummary.reason, 'budget-exceeded');
    assert.equal(terminal.job.localTermination, 'confirmed');
    const result = payload(await second.client.callTool({ name: 'result', arguments: { jobId: started.jobId } }));
    assert.equal(result.reason, 'budget-exceeded');
    assert.equal(result.disposition, 'blocked');
    assert.equal(result.budgetExceeded.kind, 'maxRuntimeMs');
    assert.equal(result.execution.toolCallCount, 1);
    assert.equal(result.resultComplete, false);
  } finally { await second.client.close(); }
});
