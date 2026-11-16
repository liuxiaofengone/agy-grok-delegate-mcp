import { createHash } from 'node:crypto';
import { z } from 'zod';

export const executionBudgetSchema = z.object({
  maxRuntimeMs: z.number().int().min(1).max(86_400_000).optional()
    .describe('Prompt runtime budget in milliseconds. For durable start, omitted maxRuntimeMs defaults to six hours; for synchronous delegate, the six-hour hard cap is separate. Both are independent of host transport timeouts.'),
  maxToolCalls: z.number().int().min(1).max(100_000).optional()
    .describe('Optional ceiling on distinct tool calls in this turn.'),
  maxRepeatedFailures: z.number().int().min(1).max(1_000).optional()
    .describe('Stop after this many ACP-failed attempts of the same command without an observed successful edit. Successful tests do not count.'),
}).strict();

// Best-effort redaction for command evidence, not a guarantee for arbitrary scripts.
// Raw commands and their outputs are never persisted by this observer.
export function redactCommand(value) {
  return String(value)
    .replace(/(\b(?:proxy-)?authorization\s*[:=]\s*["']?\s*(?:Bearer|Basic)\s+)[^"'\s;]+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/((?:--?|\b)(?:api[-_]?key|auth[-_]?token|access[-_]?token|token|password|passwd|secret|authorization)\b[\s=:]+)(?:"[^"]*"|'[^']*'|[^\s;]+)/gi, '$1[REDACTED]')
    .replace(/(\b[A-Z_]*(?:TOKEN|PASSWORD|SECRET|API_KEY)[A-Z_]*\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s;]+)/gi, '$1[REDACTED]')
    .slice(0, 2_000);
}

export function createExecutionObserver(budget = {}) {
  const calls = new Map();
  const failures = new Map();
  const lastCommands = [];
  let toolCallCount = 0;
  let commandCount = 0;
  let exceeded = null;
  const trip = (kind, observed) => {
    if (!exceeded) exceeded = { kind, limit: budget[kind], observed };
  };
  const settle = (id, status) => {
    if (!['completed', 'failed', 'cancelled'].includes(status)) return;
    const call = calls.get(id);
    if (!call) return;
    call.status = status;
    const record = lastCommands.find(c => c.toolCallId === id);
    if (record) record.status = status;
    if (call.settled) return;
    if (call.kind === 'edit' && status === 'completed') { failures.clear(); call.settled = true; }
    if (!call.key) return;
    call.settled = true;
    if (status === 'completed') failures.delete(call.key);
    if (status === 'failed') {
      const count = (failures.get(call.key) || 0) + 1;
      failures.set(call.key, count);
      if (budget.maxRepeatedFailures && count >= budget.maxRepeatedFailures) trip('maxRepeatedFailures', count);
    }
  };
  return {
    record(up) {
      const id = up.toolCallId;
      if (!['tool_call', 'tool_call_update'].includes(up.sessionUpdate) || id == null) return exceeded;
      if (!calls.has(id)) {
        toolCallCount++;
        calls.set(id, { kind: up.kind, title: up.title, status: up.status || 'pending', command: null, key: null, settled: false, isCommand: false });
        if (budget.maxToolCalls && toolCallCount > budget.maxToolCalls) trip('maxToolCalls', toolCallCount);
      }
      const call = calls.get(id);
      if (up.kind) call.kind = up.kind;
      if (typeof up.title === 'string') call.title = up.title;
      if (typeof up.rawInput?.command === 'string') call.command = up.rawInput.command;
      if (call.kind === 'execute') {
        if (!call.isCommand) {
          call.isCommand = true;
          commandCount++;
          lastCommands.push({ toolCallId: id, command: '(command input pending)', status: call.status });
          if (lastCommands.length > 20) lastCommands.shift();
        }
        const raw = call.command ?? (typeof call.title === 'string' && !/^`?\s*(?:shell|terminal|execute|run(?: command)?)\s*`?$/i.test(call.title) ? call.title : null);
        if (raw) {
          if (call.command) call.key = createHash('sha256').update(call.command.trim()).digest('hex');
          const record = lastCommands.find(c => c.toolCallId === id);
          if (record) record.command = redactCommand(raw);
        }
      }
      if (Array.isArray(up.content) && up.content.some(c => c?.type === 'diff' && typeof c.path === 'string' && c.path)) failures.clear();
      settle(id, up.status || call.status);
      return exceeded;
    },
    expire(elapsedMs) { trip('maxRuntimeMs', elapsedMs); return exceeded; },
    snapshot() {
      return { toolCallCount, commandCount, activeToolCallCount: [...calls.values()].filter(c => !['completed', 'failed', 'cancelled'].includes(c.status)).length,
        lastCommands: lastCommands.map(c => ({ ...c })), budgetExceeded: exceeded ? { ...exceeded } : null };
    },
  };
}
