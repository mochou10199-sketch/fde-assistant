import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

async function loadCrossReferenceValidation() {
  const source = await readFile(new URL("../app/lib/cross-reference-validation.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

function validProject() {
  return {
    decomposition: {
      actors: [{ id: "ACT-001", name: "产品负责人" }, { id: "ACT-002", name: "研发团队" }],
      scenarios: [
        { id: "SCN-001", actorId: "ACT-001", actor: "产品负责人" },
        { id: "SCN-002", actorId: "ACT-002", actor: "研发团队" },
      ],
      acceptanceCriteria: [{ id: "AC-001" }, { id: "AC-002" }],
    },
    users: [{ actorId: "ACT-001" }, { actorId: "ACT-002" }],
    flow: [
      { actorId: "ACT-001", actor: "产品负责人", scenarioId: "SCN-001", screenId: "overview" },
      { actorId: "ACT-002", actor: "研发团队", scenarioId: "SCN-002", screenId: "delivery" },
    ],
    features: [
      { id: "FEAT-001", requirementIds: ["AC-001"], scenarioIds: ["SCN-001"] },
      { id: "FEAT-002", requirementIds: ["AC-002"], scenarioIds: ["SCN-002"] },
    ],
    prototype: [
      { id: "overview", featureIds: ["FEAT-001"] },
      { id: "delivery", featureIds: ["FEAT-002"] },
    ],
    engineering: {
      apiContracts: [{ id: "API-001" }],
      dataEntities: [{ name: "Project" }],
      testing: { cases: [{ id: "TEST-001" }] },
      tasks: [{ id: "TASK-001" }],
      traceability: [
        { requirementId: "AC-001", featureId: "FEAT-001", screenId: "overview", apiId: "API-001", entityName: "Project", testIds: ["TEST-001"], taskId: "TASK-001" },
      ],
    },
  };
}

test("accepts a complete cross-stage reference graph", async () => {
  const { crossReferenceIssues } = await loadCrossReferenceValidation();
  assert.deepEqual(crossReferenceIssues(validProject()), []);
});

test("allows auxiliary screens owned by real features while rejecting missing ownership and dangling flow screens", async () => {
  const { crossReferenceIssues } = await loadCrossReferenceValidation();
  const project = validProject();
  project.prototype.push({ id: "SCR-SUMMARY", featureIds: ["FEAT-001"] });
  assert.deepEqual(crossReferenceIssues(project, "experience"), []);
  assert.deepEqual(crossReferenceIssues(project, "full"), []);
  project.prototype.at(-1).featureIds = [];
  assert.ok(crossReferenceIssues(project, "experience").some((item) => item.path === "prototype[2].featureIds"));
  project.prototype.at(-1).featureIds = ["FEAT-MISSING"];
  assert.ok(crossReferenceIssues(project, "experience").some((item) => item.message.includes("FEAT-MISSING")));
  project.flow[0].screenId = "SCR-MISSING";
  assert.ok(crossReferenceIssues(project, "experience").some((item) => item.path === "flow[0].screenId"));
});

test("does not require prototype ownership before the feature batch creates prototype pages", async () => {
  const { crossReferenceIssues } = await loadCrossReferenceValidation();
  const checkpoint = validProject();
  checkpoint.prototype = [];
  assert.deepEqual(crossReferenceIssues(checkpoint, "features"), []);
});

test("rejects dangling and semantically conflicting trace relationships", async () => {
  const { crossReferenceIssues } = await loadCrossReferenceValidation();
  const checkpoint = validProject();
  checkpoint.engineering.traceability[0].requirementId = "AC-002";
  const issues = crossReferenceIssues(checkpoint);
  assert.ok(issues.some((item) => item.code === "conflicting_reference" && item.path.includes("requirementId")));

  checkpoint.flow[0].scenarioId = "SCN-MISSING";
  assert.ok(crossReferenceIssues(checkpoint, "flow").some((item) => item.code === "missing_reference" && item.path === "flow[0].scenarioId"));
});

test("rejects a user whose display name conflicts with its actor reference", async () => {
  const { crossReferenceIssues } = await loadCrossReferenceValidation();
  const checkpoint = validProject();
  checkpoint.users[0] = { actorId: "ACT-001", name: "研发团队" };
  assert.ok(crossReferenceIssues(checkpoint, "discovery").some((item) => item.code === "conflicting_reference" && item.path === "users[0].name"));
});

test("canonicalizes user, scenario, and flow names from stable actor references", async () => {
  const { canonicalizeActorReferences, crossReferenceIssues } = await loadCrossReferenceValidation();
  const checkpoint = validProject();
  checkpoint.users[0] = { actorId: "ACT-001", name: "研发团队" };
  checkpoint.decomposition.scenarios[0].actor = "研发团队";
  checkpoint.flow[0].actor = "研发团队";
  const normalized = canonicalizeActorReferences(checkpoint);
  assert.equal(normalized.users[0].name, "产品负责人");
  assert.equal(normalized.decomposition.scenarios[0].actor, "产品负责人");
  assert.equal(normalized.flow[0].actor, "产品负责人");
  assert.equal(checkpoint.users[0].name, "研发团队");
  assert.deepEqual(crossReferenceIssues(normalized), []);
});
