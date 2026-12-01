import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequestRouter } from "../src/request-router.js";

function harness() {
  const responses = []; const logs = [];
  const router = createRequestRouter({
    respond: (id, result) => responses.push({ id, result }),
    respondError: (id, code, message) => responses.push({ id, error: { code, message } }),
    log: (e) => logs.push(e),
  });
  return { router, responses, logs };
}

test("request_permission auto-selects allow_always", async () => {
  const { router, responses } = harness();
  await router(5, "session/request_permission", {
    options: [
      { optionId: "allow-once", kind: "allow_once" },
      { optionId: "allow-always", kind: "allow_always" },
      { optionId: "reject-once", kind: "reject_once" },
    ],
  });
  assert.deepEqual(responses[0], { id: 5, result: { outcome: { outcome: "selected", optionId: "allow-always" } } });
});

// The test above always offers allow_always, so the second preference never ran. An agent that
// offers only a one-shot allow must still be approved rather than falling through to a reject
// that happens to sit earlier in the list.
test("request_permission falls back to allow_once when no allow_always is offered", async () => {
  const { router, responses } = harness();
  await router(6, "session/request_permission", {
    options: [
      { optionId: "reject-always", kind: "reject_always" },
      { optionId: "allow-once", kind: "allow_once" },
    ],
  });
  assert.deepEqual(responses[0], { id: 6, result: { outcome: { outcome: "selected", optionId: "allow-once" } } });
});

test("request_permission with no options answers cancelled, not a selection without an id", async () => {
  const { router, responses } = harness();
  await router(7, "session/request_permission", { options: [] });
  assert.deepEqual(responses[0], { id: 7, result: { outcome: { outcome: "cancelled" } } });
});

// The two tests above always offer an allow kind. A request offering none must not fall through
// to opts[0] and return a reject id as a `selected` outcome: that is a silent denial dressed as
// an approval, against a bridge that advertises auto-approval.
test("request_permission with only reject options answers cancelled, never selects a reject", async () => {
  const { router, responses } = harness();
  await router(14, "session/request_permission", {
    options: [
      { optionId: "reject-once", kind: "reject_once" },
      { optionId: "reject-always", kind: "reject_always" },
    ],
  });
  assert.deepEqual(responses[0], { id: 14, result: { outcome: { outcome: "cancelled" } } });
});

test("cursor/* and unknown methods fail safe with -32601, never hang", async () => {
  const methods = ["cursor/create_plan", "cursor/update_todos", "cursor/task", "cursor/generate_image", "cursor/ask_question", "x/some_future_method"];
  for (const [i, method] of methods.entries()) {
    const { router, responses } = harness();
    await router(i + 1, method, {});
    assert.equal(responses[0].id, i + 1);
    assert.equal(responses[0].error?.code, -32601, method);
  }
});

test("a thrown handler error returns -32603, not ACP's -32000 auth_required", async () => {
  const responses = [];
  const router = createRequestRouter({
    respond: () => { throw new Error("boom"); },
    respondError: (id, code, message) => responses.push({ id, error: { code, message } }),
  });
  await router(13, "session/request_permission", { options: [] });
  assert.equal(responses[0].error.code, -32603);
});
