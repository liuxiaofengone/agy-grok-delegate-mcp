import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runDelegate } from '../src/delegate.js';
import { startInputSchema } from '../src/job-contract.js';
import { createJob, readJobState, writeJobCancelRequest } from '../src/job-store.js';
import { runDelegationJob } from '../src/job-runner.js';
import { runDelegateTool } from '../src/server.js';
import { redactCommand } from '../src/execution-observer.js';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { cancelPersistentJob } from '../src/job-tools.js';

function clientFor(prompt) {
  const client = new EventEmitter();
  Object.assign(client, {
    start: async () => {}, initialize: async () => {},
    newSession: async () => ({ sessionId: 'guardrail-session' }),
    setModel: async () => {}, setConfigOption: async () => {}, setMode: async () => {},
    stop: async () => true, cancel: async () => {},
    prompt: async () => prompt(client),
  });
  return client;
}
function emit(client, update) { client.emit('update', { update }); }
function command(client, id, value, status = 'pending') {
  emit(client, { sessionUpdate: 'tool_call', toolCallId: id, kind: 'execute',
    title: value, rawInput: { command: value }, status });
}
function finish(client, id, status) {
  emit(client, { sessionUpdate: 'tool_call_update', toolCallId: id, status });
}
function answer(client) {
  emit(client, { sessionUpdate: 'agent_message_chunk', content: { text: 'done' } });
  return { stopReason: 'end_turn' };
}
const base = { workspace: process.cwd(), spec: 'bounded test', model: 'composer-2.5', heartbeatMs: 0 };

test('execution budgets survive schema parsing and reject unsafe values', () => {
  const executionBudget = { maxRuntimeMs: 60000, maxToolCalls: 40, maxRepeatedFailures: 3 };
  assert.deepEqual(startInputSchema.parse({ ...base, executionBudget }).executionBudget, executionBudget);
  for (const invalid of [{ maxToolCalls: 0 }, { maxRuntimeMs: -1 }, { maxRepeatedFailures: 1.5 }, { maxRepeatedCommand: 2 }]) {
    assert.equal(startInputSchema.safeParse({ ...base, executionBudget: invalid }).success, false);
  }
});

test('command evidence is deduplicated, bounded, and redacts credentials', async () => {
  const snapshots = [];
  const out = await runDelegate({ ...base, onExecutionUpdate: s => snapshots.push(s),
    clientFactory: () => clientFor(client => {
      for (let i = 0; i < 24; i++) {
        const value = 'ssh example.test echo ' + i + ' --token secret-canary';
        command(client, 'cmd-' + i, value);
        command(client, 'cmd-' + i, value);
        finish(client, 'cmd-' + i, 'completed');
      }
      return answer(client);
    }),
  });
  assert.equal(out.execution.toolCallCount, 24);
  assert.equal(out.execution.commandCount, 24);
  assert.equal(out.execution.lastCommands.length, 20);
  assert.equal(out.execution.lastCommands.at(-1).status, 'completed');
  assert.doesNotMatch(JSON.stringify(snapshots) + JSON.stringify(out.execution), /secret-canary/);
  assert.match(out.execution.lastCommands.at(-1).command, /REDACTED/);
});

test('a tool-call budget interrupts the actual turn with structured evidence', async () => {
  await assert.rejects(runDelegate({ ...base, executionBudget: { maxToolCalls: 2 },
    clientFactory: () => clientFor(client => {
      for (let i = 0; i < 3; i++) { command(client, 'cmd-' + i, 'git status'); finish(client, 'cmd-' + i, 'completed'); }
      return answer(client);
    }),
  }), err => {
    assert.equal(err.reason, 'budget-exceeded');
    assert.deepEqual(err.budgetExceeded, { kind: 'maxToolCalls', limit: 2, observed: 3 });
    assert.equal(err.execution.toolCallCount, 3);
    return true;
  });
});

test('repeated successful tests are allowed, unchanged repeated failures stop', async () => {
  const run = statuses => runDelegate({ ...base, executionBudget: { maxRepeatedFailures: 2 },
    clientFactory: () => clientFor(client => {
      statuses.forEach((status, i) => { command(client, String(i), 'npm test'); finish(client, String(i), status); });
      return answer(client);
    }),
  });
  assert.equal((await run(['completed', 'completed', 'completed'])).result, 'done');
  await assert.rejects(run(['failed', 'failed']), err => err.reason === 'budget-exceeded'
    && err.budgetExceeded.kind === 'maxRepeatedFailures');
});

test('an intervening edit resets failure history and duplicate statuses do not count twice', async () => {
  const out = await runDelegate({ ...base, executionBudget: { maxRepeatedFailures: 2 },
    clientFactory: () => clientFor(client => {
      command(client, 'first', 'npm test'); finish(client, 'first', 'failed'); finish(client, 'first', 'failed');
      emit(client, { sessionUpdate: 'tool_call', toolCallId: 'edit', kind: 'edit', title: 'Edit test', status: 'completed' });
      command(client, 'second', 'npm test'); finish(client, 'second', 'failed');
      return answer(client);
    }),
  });
  assert.equal(out.result, 'done');
});

test('runtime budget stops a silent prompt without relying on shell output', async () => {
  await assert.rejects(runDelegate({ ...base, executionBudget: { maxRuntimeMs: 30 }, hardCapMs: 500,
    clientFactory: () => clientFor(() => new Promise(() => {})),
  }), err => err.reason === 'budget-exceeded' && err.budgetExceeded.kind === 'maxRuntimeMs');
});

test('live plan progress is reported without inventing todos', async () => {
  const snapshots = [];
  await runDelegate({ ...base, onExecutionUpdate: s => snapshots.push(s),
    clientFactory: () => clientFor(client => {
      emit(client, { sessionUpdate: 'plan', entries: [{ content: 'implement', status: 'completed', priority: 'high' },
        { content: 'verify', status: 'in_progress', priority: 'high' }] });
      return answer(client);
    }),
  });
  assert.ok(snapshots.some(s => s.execution.progressSource === 'plan'
    && s.todoProgress.total === 2 && s.todoProgress.completed === 1));
});

async function jobFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'cursor-guardrails-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const job = await createJob({ root, request: { spec: 'test', workspace: root, model: 'composer-2.5' } });
  return { root, jobId: job.jobId };
}

test('running jobs persist execution evidence and do not claim not-started', async t => {
  const fixture = await jobFixture(t);
  const outcome = await runDelegationJob({ ...fixture, runDelegate: async options => {
    options.onClientReady({ stop: async () => true });
    options.onSessionReady('running-session');
    await options.beforePrompt({ sessionId: 'running-session' });
    options.onExecutionUpdate?.({ execution: { toolCallCount: 1, commandCount: 1, lastCommands: [{ command: 'ssh host npm test', status: 'pending' }] }, todoProgress: null });
    options.onProgress('running: ssh host npm test');
    const deadline = Date.now() + 1_000;
    let state = await readJobState(fixture.root, fixture.jobId);
    while ((state.localTermination !== 'unknown' || state.execution?.toolCallCount !== 1) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
      state = await readJobState(fixture.root, fixture.jobId);
    }
    assert.equal(state.localTermination, 'unknown');
    assert.equal(state.execution.toolCallCount, 1);
    return { result: 'done', completion: 'completed', resultComplete: true };
  } });
  assert.equal(outcome.execution.toolCallCount, 1);
  assert.equal(outcome.completion, 'completed');
});

test('cancel race preserves complete output and live progress in the terminal result', async t => {
  const fixture = await jobFixture(t);
  const outcome = await runDelegationJob({ ...fixture, runDelegate: async options => {
    options.onClientReady({ stop: async () => true, cancel: async () => {} });
    options.onSessionReady('cancel-session');
    await options.beforePrompt({ sessionId: 'cancel-session' });
    await writeJobCancelRequest(fixture.root, fixture.jobId, { force: false });
    return { result: 'complete report', completion: 'completed', resultComplete: true,
      todoProgress: { total: 1, completed: 1, inProgress: 0, pending: 0, cancelled: 0 } };
  } });
  assert.equal(outcome.status, 'cancelled');
  assert.equal(outcome.completion, 'completed-during-cancel');
  assert.equal(outcome.resultComplete, true);
  assert.equal(outcome.delegateResult.result, 'complete report');
  assert.equal(outcome.todoProgress.completed, 1);
});

test('a cancelled ACP prompt is never reported as successful work', async t => {
  const fixture = await jobFixture(t);
  const outcome = await runDelegationJob({ ...fixture, runDelegate: async options => {
    options.onClientReady({ stop: async () => true });
    return { result: 'partial report', stopReason: 'cancelled', completion: 'aborted', resultComplete: false };
  } });
  assert.equal(outcome.status, 'cancelled');
  assert.equal(outcome.completion, 'aborted');
  assert.equal(outcome.resultComplete, false);
});

test('synchronous MCP budget errors preserve structured command evidence', async () => {
  const result = await runDelegateTool({
    args: { ...base, executionBudget: { maxToolCalls: 1 } }, inFlight: new Map(),
    runDelegate: options => runDelegate({ ...options, clientFactory: () => clientFor(client => {
      command(client, 'a', 'git status'); finish(client, 'a', 'completed');
      command(client, 'b', 'git diff'); finish(client, 'b', 'completed');
      return answer(client);
    }) }),
  });
  assert.equal(result.isError, true);
  const evidence = JSON.parse(result.content[0].text);
  assert.equal(evidence.reason, 'budget-exceeded');
  assert.equal(evidence.disposition, 'blocked');
  assert.equal(evidence.execution.commandCount, 2);
});

test('resumed history is excluded from budgets and command evidence', async () => {
  const client = clientFor(client => { command(client, 'new', 'git status'); finish(client, 'new', 'completed'); return answer(client); });
  client.loadSession = async () => {
    command(client, 'old-a', 'ssh old-host npm test');
    command(client, 'old-b', 'ssh old-host npm test');
  };
  const result = await runDelegate({ ...base, resumeSessionId: 'old-session',
    executionBudget: { maxToolCalls: 1 }, clientFactory: () => client });
  assert.equal(result.execution.toolCallCount, 1);
  assert.equal(result.execution.lastCommands[0].command, 'git status');
});

test('force cancellation still aborts when the ACP cancel notification never settles', async t => {
  const fixture = await jobFixture(t);
  const outcome = await runDelegationJob({ ...fixture, cancelPollMs: 5, forceGraceMs: 5,
    runDelegate: async options => {
      options.onClientReady({ stop: async () => true, cancel: () => new Promise(() => {}) });
      options.onSessionReady('stuck-cancel');
      await options.beforePrompt({ sessionId: 'stuck-cancel' });
      await writeJobCancelRequest(fixture.root, fixture.jobId, { force: true });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('force cancel was blocked')), 1500);
        options.signal.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), { reason: 'aborted' })); }, { once: true });
      });
    },
  });
  assert.equal(outcome.completion, 'aborted');
  assert.equal(outcome.status, 'cancelled');
});

test('standard Authorization values are fully redacted even in remote quoted commands', () => {
  for (const value of [
    'curl -H "Authorization: Bearer HEADER_CANARY" https://example.invalid',
    "curl -H 'Authorization: Basic HEADER_CANARY' https://example.invalid",
    'ssh host \'curl -H "Authorization: Bearer HEADER_CANARY" https://example.invalid\'',
    'curl -H "Authorization: HEADER_CANARY" https://example.invalid',
  ]) {
    assert.doesNotMatch(redactCommand(value), /HEADER_CANARY/);
  }
});

test('late command inputs identify different failures and preserve real command evidence', async () => {
  const out = await runDelegate({ ...base, executionBudget: { maxRepeatedFailures: 2 },
    clientFactory: () => clientFor(client => {
      ['npm test', 'git diff --check'].forEach((value, i) => {
        emit(client, { sessionUpdate: 'tool_call', toolCallId: String(i), kind: 'execute', title: 'Shell', status: 'pending' });
        emit(client, { sessionUpdate: 'tool_call_update', toolCallId: String(i), rawInput: { command: value }, status: 'failed' });
      });
      return answer(client);
    }),
  });
  assert.deepEqual(out.execution.lastCommands.map(c => c.command), ['npm test', 'git diff --check']);
});

test('titles without actual command input never establish repeated failure identity', async () => {
  const out = await runDelegate({ ...base, executionBudget: { maxRepeatedFailures: 2 },
    clientFactory: () => clientFor(client => {
      for (let i = 0; i < 3; i++) {
        emit(client, { sessionUpdate: 'tool_call', toolCallId: String(i), kind: 'execute', title: 'Run the test command', status: 'failed' });
      }
      return answer(client);
    }),
  });
  assert.equal(out.result, 'done');
});

test('force upgrade preserves first cancellation time for completion ordering', async t => {
  const fixture = await jobFixture(t);
  let instant = '2026-11-08T01:00:00.000Z';
  const now = () => instant;
  const outcome = await runDelegationJob({ ...fixture, now, runDelegate: async options => {
    options.onClientReady({ stop: async () => {
      instant = '2026-11-08T01:00:03.000Z';
      await writeJobCancelRequest(fixture.root, fixture.jobId, { force: true, now });
      return true;
    } });
    options.onSessionReady('ordering-session');
    await options.beforePrompt({ sessionId: 'ordering-session' });
    instant = '2026-11-08T01:00:01.000Z';
    await writeJobCancelRequest(fixture.root, fixture.jobId, { force: false, now });
    instant = '2026-11-08T01:00:02.000Z';
    return { result: 'finished', completion: 'completed', resultComplete: true };
  } });
  assert.equal(outcome.completion, 'completed-during-cancel');
});

test('terminal commit honors cancellation accepted after the final poll read', async t => {
  const fixture = await jobFixture(t);
  const read = fs.promises.readFile;
  let armed = false;
  let intercepted = false;
  let accepted;
  const restore = () => { fs.promises.readFile = read; syncBuiltinESMExports(); };
  t.after(restore);
  fs.promises.readFile = async function(file, ...args) {
    if (armed && String(file).endsWith('cancel.json')) {
      armed = false;
      let value, failure;
      try { value = await read(file, ...args); } catch (error) { failure = error; }
      accepted = await cancelPersistentJob({ ...fixture, force: false });
      intercepted = true;
      if (failure) throw failure;
      return value;
    }
    return read(file, ...args);
  };
  syncBuiltinESMExports();
  const outcome = await runDelegationJob({ ...fixture, cancelPollMs: 10000,
    runDelegate: async options => {
      options.onClientReady({ stop: async () => { armed = true; return true; } });
      options.onSessionReady('final-window');
      await options.beforePrompt({ sessionId: 'final-window' });
      return { result: 'complete report', completion: 'completed', resultComplete: true };
    },
  });
  restore();
  assert.equal(intercepted, true);
  assert.equal(accepted.status, 'cancelling');
  assert.equal(outcome.status, 'cancelled');
  assert.equal(outcome.delegateResult.result, 'complete report');
  const state = await readJobState(fixture.root, fixture.jobId);
  assert.equal(state.status, 'cancelled');
  assert.equal(state.cancelRequested, true);
});
