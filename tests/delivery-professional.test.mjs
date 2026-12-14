import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { loadTypeScript } from "./helpers/load-typescript.mjs";
const reviewModule = await loadTypeScript(new URL("../app/lib/delivery-review.ts", import.meta.url));
const artifactModule = await loadTypeScript(new URL("../app/lib/engineering-artifacts.ts", import.meta.url));
const fileModule = await loadTypeScript(new URL("../app/lib/delivery-files.ts", import.meta.url));
const markdownModule = await loadTypeScript(new URL("../app/lib/markdown-export.ts", import.meta.url));
const projectFixture = () => ({
  title: "客户记录工具", idea: "给团队记录客户名称并按权限读取", oneLiner: "帮助团队保存客户记录并核对交付条件", provenance: { origin: "model", label: "模型建议", generatedAt: "2026-10-03T00:00:00.000Z" },
  decomposition: { facts: ["客户需要保存名称"], goal: "保存并读取客户名称", actors: [], scenarios: [], inputs: ["客户名称"], outputs: ["客户记录"], assumptions: [], constraints: [], openQuestions: ["谁可以读取客户记录？"], acceptanceCriteria: [{ id: "AC-001", criterion: "授权人员可以读取客户记录", verification: "验证访问权限" }], outOfScope: ["本期不接入外部系统"] },
  brief: { problem: "客户记录分散", solution: "集中记录客户", goal: "保存客户名称", constraints: "受控访问" }, users: [], flow: [{ title: "读取客户", description: "读取记录", actorId: "ACT-001", actor: "成员", scenarioId: "SCN-001", preconditions: [], inputs: [], systemActions: [], outputs: [], exceptions: [], screenId: "screen-customer" }],
  features: [{ id: "FEAT-001", title: "读取客户", description: "成员只能读取授权客户记录", value: "减少查找成本", priority: "P0", userStory: "读取授权客户", requirementIds: ["AC-001"], scenarioIds: ["SCN-001"], preconditions: [], acceptanceCriteria: ["授权后读取成功"], businessRules: ["成员只能读取授权客户记录"], edgeCases: [], dependencies: [] }],
  prototype: [{ id: "screen-customer", title: "客户列表", label: "客户", description: "展示授权客户", cta: "读取", route: "/customers", featureIds: ["FEAT-001"], layout: [], components: [], states: [], interactions: [], dataBindings: [], accessibility: [] }],
  tech: { conclusion: "需要验证权限", score: 90, summary: "使用明确接口读取记录", stack: ["HTTP"], risks: ["权限配置错误可能暴露未授权客户"], architecture: [], assumptions: [], verificationPlan: ["测试未授权访问"], operationalNotes: [] }, docs: [],
  engineering: { documents: [], directory: [], architectureDecisions: [], frontend: [], backend: [], apiContracts: [{ id: "API-001", method: "GET", path: "/customers/:customerId", purpose: "读取客户", auth: "Bearer token，校验客户访问权限", request: { contentType: "application/json", fields: [{ name: "customerId", type: "string", required: true, description: "客户ID", example: "c1" }, { name: "includeArchived", type: "boolean", required: false, description: "是否包含归档", example: "false" }] }, response: { successStatus: "200 OK", contentType: "application/json", fields: [{ name: "id", type: "string", required: true, description: "客户ID", example: "c1" }, { name: "name", type: "string", required: true, description: "客户名称", example: "客户甲" }] }, errors: [{ code: "ACCESS_DENIED", when: "未授权", response: "拒绝读取" }], idempotency: "读取幂等", timeout: "5秒", retryPolicy: "网络失败重试", rateLimit: "每分钟限额", requestExample: '{"customerId":"c1","includeArchived":false}', responseExample: '{"id":"c1","name":"客户甲"}', sideEffects: "无业务写入" }],
    dataEntities: [{ name: "Customer", purpose: "保存客户记录", primaryKey: "id", fields: [{ name: "id", type: "string", required: true, description: "客户ID", source: "创建记录" }, { name: "name", type: "string", required: true, description: "客户名称", source: "用户输入" }], indexes: ["主键索引"], relationships: [], constraints: ["名称不能为空"], lifecycle: ["创建", "归档"], retention: "由团队确认" }], stateModels: [{ id: "STATE-001", name: "客户状态", initialState: "active", states: ["active", "archived"], terminalStates: ["archived"], transitions: [{ from: "active", event: "归档", to: "archived", guard: "有归档权限", sideEffect: "记录审计" }] }], nonFunctionalRequirements: [], aiPlan: [], security: [], testing: { strategy: "权限验证", levels: [], entryCriteria: [], exitCriteria: [], evaluation: [], cases: [{ id: "TEST-001", title: "未授权读取被拒绝", type: "权限", priority: "P0", preconditions: ["准备未授权账户"], steps: ["读取客户"], expected: "访问被拒绝", expectedEvidence: "HTTP拒绝记录", testData: [], cleanup: "删除测试记录", automation: "契约测试" }] }, deployment: { environments: [], configuration: [], pipeline: [], observability: [], rollback: [], backupAndRecovery: [], incidentResponse: [] }, tasks: [{ id: "TASK-001", title: "实现读取", type: "后端", priority: "P0", assigneeRole: "后端研发", estimate: "评审后确认", description: "实现客户读取和权限边界", dependsOn: [], deliverable: "读取接口及权限测试", acceptance: ["授权读取成功", "未授权读取失败"], definitionOfDone: ["测试留证"] }], traceability: [{ requirementId: "AC-001", featureId: "FEAT-001", screenId: "screen-customer", apiId: "API-001", entityName: "Customer", testIds: ["TEST-001"], taskId: "TASK-001", status: "to_confirm", note: "权限读取追踪" }] },
});

test("critical questions cannot be skipped or deferred without a decision", () => {
  const decisions = reviewModule.initialDecisions(["是否多租户？"]);
  assert.equal(reviewModule.decisionBlockers(decisions).length, 1);
  decisions[0] = { ...decisions[0], status: "deferred", conclusion: "等访谈后确认", impact: "影响数据隔离" };
  assert.equal(reviewModule.decisionBlockers(decisions).length, 1);
  decisions[0].blocking = false;
  assert.equal(reviewModule.decisionBlockers(decisions).length, 0);
  decisions[0].status = "assumption";
  assert.equal(reviewModule.validateDecisions(decisions, ["是否多租户？"]), true);
  assert.equal(reviewModule.validateDecisions(decisions, ["另一个问题"]), false);
});

test("simple continuation records unanswered questions as deferred without inventing answers", () => {
  const questions = ["主要给谁用？", "接入哪些系统？"];
  const original = reviewModule.initialDecisions(questions);
  original[0] = { ...original[0], status: "answered", conclusion: "仅内部员工使用", impact: "账号限制为内部员工" };
  const decisions = reviewModule.deferUnansweredQuestions(questions, original);
  assert.deepEqual(decisions[0], original[0]);
  assert.equal(decisions[1].status, "deferred");
  assert.equal(decisions[1].blocking, false);
  assert.match(decisions[1].conclusion, /尚未回答/);
  assert.match(decisions[1].impact, /不将缺失信息视为客户事实/);
  assert.equal(original[1].status, "unresolved");
  assert.equal(reviewModule.validateDecisions(decisions, questions), true);
  assert.deepEqual(reviewModule.decisionBlockers(decisions), []);
});

test("semantic findings must cite two real objects and exact source evidence", () => {
  const sources = { "FEAT-001": "仅管理员可以删除记录", "API-001": "所有成员可以删除记录" };
  const finding = { id: "SEM-001", category: "权限", severity: "blocker", message: "功能与接口允许删除的角色不一致", leftRef: "FEAT-001", leftEvidence: "仅管理员可以删除", rightRef: "API-001", rightEvidence: "所有成员可以删除", recommendation: "确认权限规则并同步修订接口" };
  assert.equal(reviewModule.validateSemanticFindings([finding], sources), true);
  assert.equal(reviewModule.validateSemanticFindings([{ ...finding, rightRef: "invented" }], sources), false);
  assert.equal(reviewModule.validateSemanticFindings([{ ...finding, rightEvidence: "接口拒绝所有访问" }], sources), false);
  assert.equal(reviewModule.validateSemanticFindings([finding, finding], sources), false);
});

test("semantic evidence matches decoded field text with quotes, newlines and backslashes without allowing paraphrases", () => {
  const evidence = '返回 {"status":"ready"}，路径 C:\\data\n下一步检查权限';
  const source = JSON.stringify({ id: "API-002", responseExample: evidence, fields: ["原始字段内容"] });
  assert.equal(source.includes(evidence), false);
  assert.equal(reviewModule.containsSemanticEvidence(source, evidence), true);
  assert.equal(reviewModule.containsSemanticEvidence(source, '返回 {"status":"done"}'), false);
  assert.equal(reviewModule.containsSemanticEvidence(source, "原始字段内容下一步检查权限"), false);
  const finding = { id: "SEM-001", category: "权限", severity: "warning", message: "接口与功能需要核对授权边界", leftRef: "API-002", leftEvidence: evidence, rightRef: "FEAT-001", rightEvidence: "授权成员可以读取", recommendation: "请核对并确认接口授权规则" };
  assert.equal(reviewModule.validateSemanticFindings([finding], { "API-002": source, "FEAT-001": JSON.stringify({ description: "授权成员可以读取" }) }), true);
});

test("failed semantic evidence produces a downloadable pending review without approving or losing findings", () => {
  const project = projectFixture();
  const decisions = reviewModule.deferUnansweredQuestions(project.decomposition.openQuestions);
  const valid = { id: "SEM-001", category: "权限", severity: "warning", message: "功能与接口授权条件需要核查", leftRef: "FEAT-001", leftEvidence: "成员只能读取授权客户记录", rightRef: "API-001", rightEvidence: "校验客户访问权限", recommendation: "由开发人员核对访问授权边界" };
  const invalid = { ...valid, id: "SEM-002", rightEvidence: "模型改写了不存在的原文" };
  project.deliveryReview = reviewModule.createPendingDeliveryReview(project, decisions, { findings: [valid, invalid], riskValidations: [] }, "SEM-002 引用证据未匹配");
  assert.equal(project.deliveryReview.semantic.status, "not_run");
  assert.equal(project.deliveryReview.semantic.findings.length, 1);
  assert.match(project.deliveryReview.semantic.unverifiedFindings[0], /模型改写/);
  assert.equal(project.deliveryReview.approvals.technical, false);
  assert.equal(project.deliveryReview.riskValidations[0].status, "unverified");
  assert.equal(reviewModule.isDeliveryReview(project.deliveryReview), true);
  assert.throws(() => markdownModule.createMarkdownDocuments(project), /评审尚未完成/);
  const files = markdownModule.createMarkdownDocuments(project, { purpose: "review" });
  assert.match(files.find((file) => file.path === "review/SEMANTIC-AUDIT.md").content, /SEM-002 引用证据未匹配/);
  assert.match(files.find((file) => file.path === "review/REVIEW-RECORD.json").content, /模型改写/);
});

test("review gates require evidence and cannot accept blocking conflicts as ordinary risk", () => {
  const project = projectFixture();
  const decisions = [{ ...reviewModule.initialDecisions(project.decomposition.openQuestions)[0], status: "answered", conclusion: "仅授权成员读取", impact: "接口必须验证权限" }];
  const review = reviewModule.createDeliveryReview(project, decisions);
  assert.equal(review.riskValidations[0].status, "unverified");
  review.semantic.status = "completed";
  review.riskValidations[0] = { ...review.riskValidations[0], method: "使用未授权账户访问", passCriteria: "返回拒绝且不泄漏数据", requiredInputs: "账户和测试记录", fallback: "暂停开放读取", status: "accepted_risk", evidence: "内部评估阶段，接入真实账户前验证" };
  review.approvals = { business: true, technical: true, reviewer: "项目评审人", note: "核对权限及延期验证条件", confirmedAt: "" };
  project.deliveryReview = review;
  assert.deepEqual(reviewModule.projectDeliveryBlockers(project), []);
  assert.ok(markdownModule.createMarkdownDocuments(project).length > 0);
  review.revision = "another-version";
  assert.throws(() => markdownModule.createMarkdownDocuments(project), /评审尚未完成/);
  const originalReview = structuredClone(review);
  const draftFiles = markdownModule.createMarkdownDocuments(project, { purpose: "review" });
  assert.match(draftFiles.find((file) => file.path === "START-HERE.md").content, /待技术评审/);
  assert.match(draftFiles.find((file) => file.path === "README.md").content, /不代表技术风险已验证/);
  const draftManifest = JSON.parse(draftFiles.find((file) => file.path === "MANIFEST.json").content);
  assert.equal(draftManifest.formallyApproved, false);
  assert.equal(draftManifest.auditStatus, "not_completed");
  assert.match(draftFiles.find((file) => file.path === "START-HERE.md").content, /整体开发准入审计尚未完成/);
  assert.equal(draftManifest.deliveryStatus, "draft_for_technical_review");
  assert.equal(draftManifest.fileCount, draftFiles.length);
  assert.deepEqual(review, originalReview, "draft download must not manufacture review approval");
  assert.ok(reviewModule.projectDeliveryBlockers(project).some((value) => value.includes("版本")));
  review.semantic.findings = [{ id: "SEM-001", category: "权限", severity: "blocker", message: "权限冲突", leftRef: "FEAT-001", leftEvidence: "成员只能读取授权客户记录", rightRef: "API-001", rightEvidence: "校验客户访问权限", recommendation: "修订后再审计", disposition: "accepted_risk", resolution: "暂时接受风险" }];
  assert.ok(reviewModule.deliveryBlockers(review).some((value) => value.includes("阻断冲突不能")));
});

test("engineering attachments preserve route semantics and reject invalid examples and primary keys", () => {
  const project = projectFixture();
  const artifacts = artifactModule.createEngineeringArtifacts(project);
  assert.equal(artifacts.issues.filter((issue) => issue.severity === "blocker").length, 0);
  const operation = artifacts.openapi.paths["/customers/{customerId}"].get;
  assert.equal(operation.requestBody, undefined);
  assert.equal(operation.parameters.find((item) => item.name === "customerId").in, "path");
  assert.equal(operation.parameters.find((item) => item.name === "includeArchived").in, "query");
  assert.ok(operation.responses["200"]);
  project.engineering.apiContracts[0].requestExample = '{"customerId":13,"includeArchived":"false"}';
  project.engineering.dataEntities[0].primaryKey = "missing";
  const bad = artifactModule.createEngineeringArtifacts(project);
  assert.ok(bad.issues.some((issue) => issue.path.includes("customerId") && issue.severity === "blocker"));
  assert.ok(bad.issues.some((issue) => issue.message.includes("主键")));
  const arraySchema = artifactModule.fieldSchema("integer[] | null", "数量");
  assert.deepEqual(artifactModule.validateExample(arraySchema, [1, 2]), []);
  assert.equal(artifactModule.validateExample(arraySchema, ["1"]).length, 1);
  assert.deepEqual(artifactModule.validateExample(arraySchema, null), []);
});

test("package includes review records and its standalone verifier detects tampered examples", async () => {
  const project = projectFixture();
  const rules = reviewModule.businessRules(project);
  assert.deepEqual(rules[0].apiIds, ["API-001"]);
  assert.deepEqual(rules[0].testIds, ["TEST-001"]);
  const files = fileModule.createDeliveryFiles(project);
  assert.ok(files.some((file) => file.path === "DELIVERY-OVERVIEW.md"));
  assert.ok(files.some((file) => file.path === "engineering/ACCEPTANCE-CASES.csv"));
  assert.match(files.find((file) => file.path === "review/RISK-VALIDATION.md").content, /尚未验证/);
  const dir = await mkdtemp(join(tmpdir(), "fde-delivery-"));
  try {
    await mkdir(join(dir, "contracts"));
    for (const file of files.filter((file) => file.path.startsWith("contracts/"))) await writeFile(join(dir, file.path), file.content);
    const script = join(dir, "contracts", "validate-delivery.py");
    const result = spawnSync("/usr/bin/python3", [script], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const openapiPath = join(dir, "contracts", "openapi.json");
    const api = JSON.parse(await readFile(openapiPath, "utf8"));
    api.paths["/customers/{customerId}"].get.responses["200"].content["application/json"].example.id = 123;
    await writeFile(openapiPath, JSON.stringify(api));
    const invalid = spawnSync("/usr/bin/python3", [script], { encoding: "utf8" });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /incorrect type/);
  } finally { await rm(dir, { recursive: true, force: true }); }
  const packageFiles = markdownModule.createMarkdownDocuments(project);
  const manifest = JSON.parse(packageFiles.find((file) => file.path === "MANIFEST.json").content);
  assert.equal(manifest.files.length, packageFiles.length);
  assert.ok(manifest.files.includes("README.md"));
});
