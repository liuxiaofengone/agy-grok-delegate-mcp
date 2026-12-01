import { z } from "zod";
import { executionBudgetSchema } from "./execution-observer.js";

export const JOB_STATUSES = Object.freeze([
  "queued",
  "starting",
  "running",
  "cancelling",
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
]);

export const TERMINAL_STATUSES = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
]);

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** @param {unknown} value */
export function isJobStatus(value) {
  return typeof value === "string" && JOB_STATUSES.includes(value);
}

/** @param {unknown} status */
export function isTerminalJobStatus(status) {
  return typeof status === "string" && TERMINAL_STATUSES.has(status);
}

export const jobIdSchema = z.string().regex(UUID_V4_RE, "jobId must be a UUID v4");

export const waitInputSchema = z.object({
  jobId: jobIdSchema,
  afterRevision: z.number().int().min(0).max(2_147_483_647).optional(),
  timeoutMs: z.number().int().min(0).max(30_000).default(20_000),
});

export const jobsInputSchema = z.object({
  includeArchived: z.boolean().default(false)
    .describe("Include jobs previously archived with the archive tool."),
  limit: z.number().int().min(1).max(100).default(50)
    .describe("Maximum number of most recent jobs to return."),
});

export const archiveInputSchema = z.object({
  jobId: jobIdSchema,
});

export const purgeInputSchema = z.object({
  jobId: jobIdSchema,
  confirm: z.boolean().default(false)
    .describe("Must be true to permanently delete this terminal job and its local evidence."),
});

export const delegateInputSchema = z.object({
  executionBudget: executionBudgetSchema.optional().describe('Optional per-task stop conditions. Omitted limits add no restriction; SSH/SCP and remote work stay available. A budget stop is failed/budget-exceeded, not successful delivery.'),
  spec: z.string().trim().min(1, "spec must not be blank").describe("Task brief: goal, scope, fixed decisions quoted exactly, acceptance criteria. Sent as written. Point at files to read rather than pasting code, or attach them with contextFiles."),
  mode: z.enum(["agent", "plan", "ask"]).default("agent").describe("agent implements; plan and ask are instructions to the agent, not limits."),
  resumeSessionId: z.string().optional().describe("Continue an existing ACP session."),
  workspace: z.string().trim().min(1, "workspace must not be blank").describe("The agent's working directory, not a limit. Smallest directory holding the task's files; with no such directory the project root is the floor. Must already exist; never create one for the call."),
  model: z.string().trim().min(1, "model must be a non-empty string").describe("Required explicit Grok Build model id (e.g. grok-4.7, grok-4.6, composer-2.5). No default: call doctor({ deep: true }) first to list available models and confirm the choice with the user before delegating."),
  effort: z.string().trim().min(1).optional().describe("Exact reasoning-effort value for the selected model, only if the model advertises an effort config option over ACP (current Grok Build models advertise none, so this fails before the prompt). Pass only when the user asks — the host's own reasoning setting is unrelated."),
  contextFiles: z.array(z.string()).optional().describe("Paths to attach instead of pasting contents into spec. Text becomes references the agent may open; images (png/jpg/gif/webp, <5MB) are sent inline. Relative paths resolve against workspace but are not limited to it. Skips are reported in protocolWarnings, never fatal."),
});

export const startInputSchema = delegateInputSchema.extend({
  clientRequestId: z.string().trim().min(1).max(200).optional()
    .describe("Stable caller-generated idempotency key. Reuse it when retrying an uncertain start response."),
});

export const JOB_SNAPSHOT_FIELDS = Object.freeze([
  "jobId",
  "status",
  "revision",
  "clientRequestId",
  "sessionId",
  "phase",
  "createdAt",
  "startedAt",
  "updatedAt",
  "finishedAt",
  "heartbeatAt",
  "lastActivityAt",
  "lastToolLabel",
  "todoProgress",
  "filesReportedByEditTools",
  "cancelRequested",
  "localTermination",
  "remoteTermination",
  "errorSummary",
  "execution",
  "completion",
  "resultComplete",
  "continuesAfterHostExit",
  "archivedAt",
  "purging",
]);

/**
 * Return only the persisted fields that form the public lifecycle contract. The request,
 * environment, protocol transcript, and runner credentials never cross this boundary.
 *
 * @param {Record<string, any>} state
 */
export function publicJobSnapshot(state) {
  /** @type {Record<string, any>} */
  const snapshot = {};
  for (const field of JOB_SNAPSHOT_FIELDS) {
    if (Object.hasOwn(state, field)) snapshot[field] = state[field];
  }
  snapshot.continuesAfterHostExit ??= true;
  snapshot.archivedAt ??= null;
  return snapshot;
}
