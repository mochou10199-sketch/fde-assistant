import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { moduleUrl } from "./helpers/load-typescript.mjs";

async function loadProjectValidation() {
  const source = await readFile(new URL("../app/lib/project-validation.ts", import.meta.url), "utf8");
  const standalone = source.replace('import { isDeliveryReview } from "./delivery-review";', `import { isDeliveryReview } from "${await moduleUrl(new URL("../app/lib/delivery-review.ts", import.meta.url))}";`).replace(
    'import { auditProject } from "./readiness";\n',
    'const auditProject = () => ({ score: 0, status: "blocked" });\n',
  );
  const output = ts.transpileModule(standalone, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

function minimalProject() {
  return {
    title: "项目",
    idea: "一个真实的项目想法",
    oneLiner: "帮助用户完成任务",
    provenance: { origin: "model", label: "模型生成", generatedAt: new Date().toISOString() },
    decomposition: { facts: [], goal: "目标", actors: [], scenarios: [], inputs: [], outputs: [], assumptions: [], constraints: [], openQuestions: [], acceptanceCriteria: [], outOfScope: [] },
    brief: { problem: "问题", solution: "方案", goal: "目标", constraints: "边界" },
    users: [],
    flow: [],
    features: [],
    prototype: [],
    tech: { conclusion: "结论", score: 0, summary: "摘要", stack: [], risks: [], architecture: [], assumptions: [], verificationPlan: [], operationalNotes: [] },
    docs: [],
    engineering: {
      documents: [], directory: [], architectureDecisions: [], frontend: [], backend: [], apiContracts: [], dataEntities: [], stateModels: [], nonFunctionalRequirements: [], aiPlan: [], security: [],
      testing: { strategy: "策略", levels: [], entryCriteria: [], exitCriteria: [], cases: [], evaluation: [] },
      deployment: { environments: [], configuration: [], pipeline: [], observability: [], rollback: [], backupAndRecovery: [], incidentResponse: [] }, tasks: [], traceability: [],
    },
  };
}

test("rejects malformed nested project data before it reaches renderers", async () => {
  const { isRestorableProject } = await loadProjectValidation();

  const malformedUser = minimalProject();
  malformedUser.users.push({ name: "用户", role: "角色", description: "描述", tags: {}, jobs: [], painPoints: [], successSignals: [], evidence: "依据" });
  assert.equal(isRestorableProject(malformedUser, false), false);

  const malformedArchitecture = minimalProject();
  malformedArchitecture.tech.architecture.push({ title: "架构", description: { toString: () => "异常对象" } });
  assert.equal(isRestorableProject(malformedArchitecture, false), false);

  const malformedReadiness = minimalProject();
  malformedReadiness.readiness = { score: 0, threshold: 90, status: "blocked", summary: "摘要", revisionCount: 0, auditedAt: new Date().toISOString(), stages: [{ id: "decompose", label: "需求拆解", score: 0, status: "fail", checks: [null] }], issues: [] };
  assert.equal(isRestorableProject(malformedReadiness, false), false);

  const forgedReadiness = minimalProject();
  forgedReadiness.readiness = { score: 0, threshold: 90, status: "blocked", summary: "摘要", revisionCount: 0, auditedAt: new Date().toISOString(), stages: [], issues: [] };
  assert.equal(isRestorableProject(forgedReadiness, false), false);
});

test("accepts a structurally valid draft without requiring readiness", async () => {
  const { isRestorableProject } = await loadProjectValidation();
  assert.equal(isRestorableProject(minimalProject(), false), true);
  assert.equal(isRestorableProject(minimalProject()), false);
});
