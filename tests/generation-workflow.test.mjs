import assert from "node:assert/strict";
import test from "node:test";
import { pipelineFor, batchIndex, reviewGate, pendingReviewGate, workflowVersion, BATCH_TIMEOUT_MS, SERVER_BATCH_BUDGET_MS } from "../app/lib/generation-workflow.ts";

test("saved legacy and new cursors retain their meaning", () => {
  assert.equal(workflowVersion({}), 1);
  assert.equal(workflowVersion({ _workflow: { version: 2 } }), 2);
  assert.equal(batchIndex("engineering-system", undefined, 1), 20);
  assert.equal(batchIndex("engineering-system", undefined, 2), 8);
  assert.equal(batchIndex("engineering-document", 0, 1), 8);
  assert.equal(batchIndex("engineering-document", 0, 2), 11);
  for (const version of [1, 2]) {
    const pipeline = pipelineFor(version);
    assert.equal(pipeline.length, 24);
    assert.equal(pipeline.at(-1).stage, "audit");
    assert.equal(pipeline.filter((batch) => batch.stage === "engineering-document").length, 12);
  }
});

test("only new tasks stop at the two review boundaries", () => {
  assert.equal(reviewGate(3, 2), "requirements");
  assert.equal(reviewGate(6, 2), "product");
  assert.equal(reviewGate(7, 2), null);
  assert.equal(reviewGate(3, 1), null);
  assert.ok(BATCH_TIMEOUT_MS > SERVER_BATCH_BUDGET_MS);
});


test("a confirmed boundary survives failure and refresh without requiring approval again", () => {
  const checkpoint = { _workflow: { version: 2, approvals: ["requirements"] } };
  assert.equal(pendingReviewGate(3, checkpoint), null);
  assert.equal(pendingReviewGate(6, checkpoint), "product");
  assert.equal(pendingReviewGate(3, { _workflow: { version: 2, approvals: "requirements" } }), "requirements");
});
