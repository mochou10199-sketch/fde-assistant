import {
  engineeringContract,
  hasApiExample,
  hasApiExampleSchema,
  hasApiPurpose,
  hasAuthPolicy,
  hasEntityLifecycleCoverage,
  hasEntityPurpose,
  hasErrorDetail,
  hasErrorTrigger,
  hasFailureHandling,
  hasFieldDescription,
  hasIdempotencyPolicy,
  hasModuleResponsibility,
  hasNfrCategory,
  hasRateLimitPolicy,
  hasRetentionPolicy,
  hasRetryPolicy,
  hasSideEffectsDescription,
  hasTestStrategy,
  hasTimeoutPolicy,
} from "./engineering-contract";
import type { DevelopmentReadiness, Project, ReadinessCheck, ReadinessCheckStatus, ReadinessStage } from "./project-types";
import { crossReferenceIssues, formatCrossReferenceIssues } from "./cross-reference-validation";

const READINESS_THRESHOLD = 90;

function check(id: string, label: string, status: ReadinessCheckStatus, detail: string, evidence: string, remediation: string): ReadinessCheck {
  return { id, label, status, detail, evidence, remediation };
}

function required(condition: boolean, id: string, label: string, detail: string, evidence: string, remediation: string) {
  return check(id, label, condition ? "pass" : "fail", detail, evidence, remediation);
}

function warning(condition: boolean, id: string, label: string, detail: string, evidence: string, remediation: string) {
  return check(id, label, condition ? "pass" : "warning", detail, evidence, remediation);
}

function unique(values: readonly string[]) {
  return new Set(values).size === values.length;
}

function completeStrings(values: readonly string[], minimum = 1) {
  return values.length >= minimum && values.every((item) => Boolean(item.trim()));
}

function completeDetailedStrings(values: readonly string[], minimum = 1, minimumLength = 12) {
  return values.length >= minimum && values.every((item) => {
    const normalized = item.replace(/\s+/g, " ").trim();
    return normalized.length >= minimumLength && !/^(待确认|建议|未知|无|实现说明|交付物|任务标题)$/.test(normalized);
  });
}

const implementationMarkers = ["输入", "输出", "处理", "异常", "边界", "验证", "权限", "依赖", "数据"];

function hasImplementationDetail(value: string, minimumMarkers = 4) {
  return implementationMarkers.filter((marker) => value.includes(marker)).length >= minimumMarkers;
}

function stage(id: string, label: string, checks: ReadinessCheck[]): ReadinessStage {
  const failures = checks.filter((item) => item.status === "fail").length;
  const warnings = checks.filter((item) => item.status === "warning").length;
  return {
    id,
    label,
    score: Math.max(0, 100 - failures * 40 - warnings * 4),
    status: failures > 0 ? "fail" : warnings > 0 ? "warning" : "pass",
    checks,
  };
}

function hasTaskCycle(project: Project) {
  const taskIds = new Set(project.engineering.tasks.map((task) => task.id));
  const graph = new Map(project.engineering.tasks.map((task) => [task.id, task.dependsOn.filter((dependency) => taskIds.has(dependency))]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    for (const dependency of graph.get(id) ?? []) if (visit(dependency)) return true;
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  return project.engineering.tasks.some((task) => visit(task.id));
}

function auditRequirementStage(project: Project) {
  const referenceIssues = crossReferenceIssues(project, "discovery");
  const decomposition = project.decomposition;
  return stage("decompose", "需求拆解", [
    required(Boolean(project.idea.trim()), "REQ-INPUT", "原始想法存在", "必须保留客户本次输入。", project.idea, "返回输入页补充真实业务想法。"),
    required(completeStrings(decomposition.facts), "REQ-FACTS", "事实有依据", "需求事实不能是空数组或空字符串。", `${decomposition.facts.length} 条事实`, "只保留客户明确提供的事实；未知内容标记为待确认。"),
    required(decomposition.actors.length >= 2 && decomposition.actors.every((actor) => completeStrings([actor.name, actor.role, actor.needs, actor.evidence])), "REQ-ACTORS", "角色完整", "至少需要主要用户和协作角色，并记录需求、职责和依据。", `${decomposition.actors.length} 个角色`, "补充真实参与角色，并给出输入依据。"),
    required(decomposition.scenarios.length >= 3 && decomposition.scenarios.every((scenario) => completeStrings([scenario.id, scenario.title]) && completeDetailedStrings([scenario.actor], 1, 3) && completeDetailedStrings([scenario.trigger, scenario.precondition, scenario.success], 3, 16) && completeDetailedStrings(scenario.steps, 3, 8) && completeDetailedStrings(scenario.exceptions, 3, 8)), "REQ-SCENARIOS", "场景完整", "至少覆盖正常、异常和人工接管场景；每个场景都必须可执行。", `${decomposition.scenarios.length} 个场景`, "补充执行角色、前置条件、至少三个具体步骤和空数据/失败/人工接管分支。"),
    required(decomposition.acceptanceCriteria.length >= 5 && decomposition.acceptanceCriteria.every((item) => completeStrings([item.id, item.criterion, item.verification])), "REQ-ACCEPTANCE", "验收标准完整", "需求必须可以被测试或用户验收。", `${decomposition.acceptanceCriteria.length} 条验收标准`, "为每个核心目标补充可观察验收条件和验证方式。"),
    required(unique(decomposition.scenarios.map((item) => item.id)) && unique(decomposition.acceptanceCriteria.map((item) => item.id)), "REQ-UNIQUE-IDS", "需求 ID 唯一", "场景和验收标准不能有重复 ID。", "场景/验收 ID 集合", "重新编号并同步所有引用。"),
    required(referenceIssues.length === 0, "REQ-CROSS-REFERENCE", "需求引用闭环", referenceIssues.length === 0 ? "用户和场景均关联到真实需求角色。" : formatCrossReferenceIssues(referenceIssues), "角色、用户、场景的稳定 ID 关联扫描", "为每个用户和场景补充真实 actorId，并保持显示名称与 ID 指向对象一致。"),
    required(completeDetailedStrings(decomposition.inputs) && completeDetailedStrings(decomposition.outputs), "REQ-IO", "输入输出完整", "每个项目至少需要一个明确输入和输出。", `输入 ${decomposition.inputs.length} 项，输出 ${decomposition.outputs.length} 项`, "补充真实输入、可观察输出及其来源。"),
    warning(decomposition.openQuestions.length === 0, "REQ-OPEN-QUESTIONS", "开放问题已处理", "仍有开放问题时可以进入评审，但不能当作已确认事实。", `${decomposition.openQuestions.length} 个开放问题`, "由客户或产品负责人逐项确认，并更新需求版本。"),
  ]);
}

function auditBriefStage(project: Project) {
  const brief = project.brief;
  return stage("brief", "项目说明", [
    required(Boolean(project.oneLiner.trim()), "BRIEF-ONELINER", "价值主张完整", "项目需要一句明确的价值主张。", project.oneLiner, "补充可被用户理解的价值主张。"),
    required(Object.values(brief).every((item) => Boolean(item.trim())), "BRIEF-FIELDS", "一页说明完整", "问题、方案、目标和边界不能为空。", "problem/solution/goal/constraints", "补全项目说明并标记未知内容。"),
    warning(brief.goal.includes(project.decomposition.goal.slice(0, Math.min(12, project.decomposition.goal.length))) || project.decomposition.goal.includes(brief.goal.slice(0, Math.min(12, brief.goal.length))), "BRIEF-LINK", "目标与需求一致", "项目说明目标应能回溯到需求目标，不能产生孤立方向。", `需求目标：${project.decomposition.goal}`, "根据需求拆解结果修订项目说明目标。"),
    warning(!/已上线|已经完成|真实用户已|收入已经|负责人是/.test(`${brief.problem}${brief.solution}${brief.goal}${brief.constraints}`), "BRIEF-FACT-BOUNDARY", "事实边界清晰", "项目说明不应把模型建议写成已发生事实。", "文本事实边界扫描", "把未经资料支持的结论改为假设、建议或待确认。"),
  ]);
}

function auditUsersStage(project: Project) {
  const users = project.users;
  return stage("users", "目标用户", [
    required(users.length >= 2, "USER-COUNT", "用户角色完整", "至少需要主要用户和协作用户。", `${users.length} 个用户`, "补充来源明确的用户角色；未知角色标记待确认。"),
    required(users.every((user) => Boolean(user.name && user.role) && completeDetailedStrings([user.description, user.evidence], 2, 20) && completeDetailedStrings(user.jobs, 2) && completeDetailedStrings(user.painPoints, 2) && completeDetailedStrings(user.successSignals, 2)), "USER-FIELDS", "用户字段完整", "每个用户必须有场景、任务、痛点、成功信号和依据，才能指导产品和验收设计。", "用户字段扫描", "补全用户任务、痛点、成功信号和来源依据；未知项必须带上下文标记待确认。"),
    required(users.filter((user) => user.primary).length === 1, "USER-PRIMARY", "主要用户唯一", "必须明确一个主要用户，避免需求优先级冲突。", `${users.filter((user) => user.primary).length} 个主要用户`, "保留一个主要用户，其他用户标记为协作用户。"),
    warning(users.every((user) => project.decomposition.actors.some((actor) => actor.name === user.name) || user.role.includes("待确认") || user.description.includes("待确认")), "USER-SOURCE", "用户可追溯", "用户应能关联需求角色，或明确标记为待确认。", "用户名称与需求角色匹配扫描", "补充用户来源或在需求阶段建立角色关系。"),
  ]);
}

function auditFlowStage(project: Project) {
  const referenceIssues = crossReferenceIssues(project, "flow");
  return stage("flow", "核心流程", [
    required(project.flow.length >= 5, "FLOW-COUNT", "核心流程完整", "核心流程至少需要 5 个可执行步骤。", `${project.flow.length} 个流程步骤`, "补充从输入到完成的可观察步骤。"),
    required(project.flow.every((item) => Boolean(item.title) && completeDetailedStrings([item.description], 1, 24) && completeDetailedStrings([item.actor, item.screenId], 2, 3) && completeDetailedStrings(item.preconditions, 1, 3) && completeDetailedStrings(item.inputs, 1, 3) && completeDetailedStrings(item.systemActions, 2, 8) && completeDetailedStrings(item.outputs, 1, 3) && completeDetailedStrings(item.exceptions, 2, 8)), "FLOW-FIELDS", "流程字段完整", "每个步骤必须有角色、前置、输入、系统处理、输出、异常和页面映射。", "流程字段扫描", "补全流程步骤的可执行输入、系统动作、输出、异常和 screenId。"),
    required(project.decomposition.scenarios.every((scenario) => scenario.steps.length >= 3 && scenario.exceptions.length >= 3), "FLOW-EXCEPTIONS", "异常路径完整", "每个场景必须有至少三个步骤和空数据、失败、人工接管分支。", "场景步骤和异常分支扫描", "补充空数据、失败、中断和人工接管路径。"),
    required(referenceIssues.length === 0, "FLOW-CROSS-REFERENCE", "流程引用闭环", referenceIssues.length === 0 ? "流程均关联到真实角色和业务场景。" : formatCrossReferenceIssues(referenceIssues), "流程 actorId、scenarioId 和屏幕引用扫描", "补充真实 actorId、scenarioId；原型完成后确保 screenId 指向真实页面。"),
    warning(unique(project.flow.map((item) => item.title)), "FLOW-UNIQUE", "流程步骤无重复", "重复标题会让原型和任务映射产生歧义。", "流程标题集合", "合并重复步骤或改为明确的不同动作。"),
  ]);
}

function auditMvpStage(project: Project) {
  const referenceIssues = crossReferenceIssues(project, "features");
  const features = project.features;
  const traceFeatureIds = new Set(project.engineering.traceability.map((item) => item.featureId));
  return stage("mvp", "MVP 功能", [
    required(features.length >= 5, "MVP-COUNT", "功能范围完整", "MVP 至少需要 5 个可评审功能。", `${features.length} 个功能`, "只补充客户输入或需求推导出的功能，不要用演示功能凑数。"),
    required(unique(features.map((feature) => feature.id)), "MVP-UNIQUE-IDS", "功能 ID 唯一", "每个功能必须有唯一 ID。", "功能 ID 集合", "重新编号并同步功能文档和追踪矩阵。"),
    required(features.every((feature) => feature.title && ["P0", "P1", "P2"].includes(feature.priority) && completeDetailedStrings([feature.description, feature.value, feature.userStory], 3, 16) && completeDetailedStrings(feature.preconditions, 1, 3) && completeDetailedStrings(feature.acceptanceCriteria, 3, 8) && completeDetailedStrings(feature.businessRules, 2, 8) && completeDetailedStrings(feature.edgeCases, 2, 8) && completeDetailedStrings(feature.dependencies, 1, 3)), "MVP-FIELDS", "功能字段完整", "每项功能必须能直接拆成用户故事、前置条件、验收标准、业务规则、边界情况和依赖。", "功能字段扫描", "补全功能级可执行设计，不要只保留功能名称、说明和价值。"),
    required(features.every((feature) => traceFeatureIds.has(feature.id)), "MVP-TRACE", "每个功能可追踪", "每个 MVP 功能必须至少关联一条真实需求追踪关系。", `${features.length - features.filter((feature) => traceFeatureIds.has(feature.id)).length} 个功能缺少追踪`, "为每个功能建立需求、页面、接口、数据、测试和任务关联；无法建立时修订功能范围。"),
    required(referenceIssues.length === 0, "MVP-CROSS-REFERENCE", "功能引用闭环", referenceIssues.length === 0 ? "每个功能均关联到真实验收标准和业务场景。" : formatCrossReferenceIssues(referenceIssues), "功能 requirementIds 和 scenarioIds 扫描", "为每个功能补充真实的 requirementIds 和 scenarioIds，不要只填写自由文本。"),
    warning(features.filter((feature) => feature.priority === "P0").length > 0, "MVP-P0", "核心功能存在", "没有 P0 功能时无法明确第一版验证路径。", `${features.filter((feature) => feature.priority === "P0").length} 个 P0 功能`, "确认至少一个真正验证核心价值的 P0 功能。"),
  ]);
}

function auditPrototypeStage(project: Project) {
  const referenceIssues = crossReferenceIssues(project, "experience");
  const screenIds = new Set(project.prototype.map((screen) => screen.id));
  const tracedScreenIds = new Set(project.engineering.traceability.map((item) => item.screenId));
  return stage("prototype", "可点击原型", [
    required(project.prototype.length >= 3, "PROTO-COUNT", "原型页面完整", "至少需要 3 个核心页面。", `${project.prototype.length} 个页面`, "补充核心任务对应的页面原型。"),
    required(unique(project.prototype.map((screen) => screen.id)), "PROTO-UNIQUE-IDS", "页面 ID 唯一", "页面 ID 不能重复。", "页面 ID 集合", "重新编号并同步功能文档和追踪矩阵。"),
    required(project.prototype.every((screen) => screen.id && screen.label && screen.title && completeDetailedStrings([screen.description], 1, 24) && completeDetailedStrings([screen.route, screen.cta], 2, 2) && completeDetailedStrings(screen.layout, 2, 3) && completeDetailedStrings(screen.components, 3, 3) && completeDetailedStrings(screen.states, 4, 3) && completeDetailedStrings(screen.interactions, 3, 8) && completeDetailedStrings(screen.dataBindings, 2, 8) && completeDetailedStrings(screen.accessibility, 2, 8)), "PROTO-FIELDS", "原型字段完整", "每个页面必须有路由、布局、组件、状态、交互、数据绑定和无障碍要求。", "原型字段扫描", "补全页面状态、交互细节、数据来源和无障碍要求。"),
    required([...screenIds].every((id) => tracedScreenIds.has(id)), "PROTO-TRACE", "页面可追踪", "每个原型页面都必须被需求追踪矩阵引用。", `${[...screenIds].filter((id) => !tracedScreenIds.has(id)).join("、") || "全部页面已关联"}`, "为页面建立真实的功能或需求关联，不要保留孤立页面。"),
    required(referenceIssues.length === 0, "PROTO-CROSS-REFERENCE", "原型引用闭环", referenceIssues.length === 0 ? "原型页面、流程、功能、场景和验收标准之间没有断链。" : formatCrossReferenceIssues(referenceIssues), "流程、功能、页面和需求的稳定 ID 关联扫描", "补齐页面 featureIds、流程 screenId，并确保每个功能和场景都有真实上下游关联。"),
  ]);
}

function auditTechStage(project: Project) {
  return stage("tech", "技术可行性", [
    required(Boolean(project.tech.conclusion && project.tech.summary) && completeDetailedStrings([project.tech.conclusion, project.tech.summary], 2, 24), "TECH-CONCLUSION", "技术结论完整", "技术结论和摘要必须解释前提、范围、限制和验证方式。", project.tech.conclusion, "补充基于需求的有条件可行性结论，不要只写‘可行’。"),
    required(project.tech.score >= 0 && project.tech.score <= 100, "TECH-SCORE", "技术分数有效", "技术分数必须处于 0 到 100，并明确是模型建议分数。", String(project.tech.score), "重新计算 0 到 100 的模型评估分数。"),
    required(project.tech.stack.length >= 3 && project.tech.architecture.length >= 4, "TECH-DESIGN", "架构设计完整", "技术栈至少 3 项，系统分层至少 4 项。", `${project.tech.stack.length} 项技术栈，${project.tech.architecture.length} 个架构模块`, "补充系统边界、依赖和技术风险。"),
    required(project.tech.risks.length >= 3 && completeDetailedStrings(project.tech.risks, 3, 20) && completeDetailedStrings(project.tech.assumptions, 3) && completeDetailedStrings(project.tech.verificationPlan, 4) && completeDetailedStrings(project.tech.operationalNotes, 3), "TECH-RISKS", "风险与验证完整", "必须同时列出风险、假设、验证计划和运行注意事项。", `${project.tech.risks.length} 个风险，${project.tech.verificationPlan.length} 个验证动作`, "补充带影响、验证动作和通过判据的风险及运行设计。"),
    warning(!/一定可以|绝对|无风险|已经验证/.test(`${project.tech.conclusion}${project.tech.summary}`), "TECH-CLAIM", "结论没有过度承诺", "模型建议不能写成绝对可行或已经验证。", "技术文本边界扫描", "改为有条件可行，并列出验证前提。"),
  ]);
}

function auditEngineeringStage(project: Project) {
  const referenceIssues = crossReferenceIssues(project, "full");
  const engineering = project.engineering;
  const requirementIds = new Set(project.decomposition.acceptanceCriteria.map((item) => item.id));
  const featureIds = new Set(project.features.map((item) => item.id));
  const screenIds = new Set(project.prototype.map((item) => item.id));
  const apiIds = new Set(engineering.apiContracts.map((item) => item.id));
  const entityNames = new Set(engineering.dataEntities.map((item) => item.name));
  const testIds = new Set(engineering.testing.cases.map((item) => item.id));
  const taskIds = new Set(engineering.tasks.map((item) => item.id));
  const traceIssues = engineering.traceability.flatMap((trace) => [
    requirementIds.has(trace.requirementId) ? "" : `${trace.requirementId} 不存在`,
    featureIds.has(trace.featureId) ? "" : `${trace.featureId} 不存在`,
    screenIds.has(trace.screenId) ? "" : `${trace.screenId} 不存在`,
    apiIds.has(trace.apiId) ? "" : `${trace.apiId} 不存在`,
    entityNames.has(trace.entityName) ? "" : `${trace.entityName} 不存在`,
    taskIds.has(trace.taskId) ? "" : `${trace.taskId} 不存在`,
    ...trace.testIds.map((id) => testIds.has(id) ? "" : `${id} 不存在`),
  ]).filter(Boolean);
  const duplicateApiPaths = engineering.apiContracts.map((api) => `${api.method} ${api.path}`).filter((key, index, all) => all.indexOf(key) !== index);
  const stateIssues = engineering.stateModels.flatMap((model) => [
    model.states.includes(model.initialState) ? "" : `${model.id} 的初始状态 ${model.initialState} 不存在`,
    model.terminalStates.every((state) => model.states.includes(state)) ? "" : `${model.id} 的终止状态必须来自 states`,
    ...model.transitions.flatMap((transition) => [
      model.states.includes(transition.from) ? "" : `${model.id} 的起始状态 ${transition.from} 不存在`,
      model.states.includes(transition.to) ? "" : `${model.id} 的目标状态 ${transition.to} 不存在`,
    ]),
  ]).filter(Boolean);
  const duplicateIds = [
    ...engineering.documents.map((item) => item.id),
    ...engineering.architectureDecisions.map((item) => item.id),
    ...engineering.frontend.map((item) => item.id),
    ...engineering.backend.map((item) => item.id),
    ...engineering.apiContracts.map((item) => item.id),
    ...engineering.dataEntities.map((item) => item.name),
    ...engineering.stateModels.map((item) => item.id),
    ...engineering.nonFunctionalRequirements.map((item) => item.id),
    ...engineering.security.map((item) => item.id),
    ...engineering.testing.cases.map((item) => item.id),
    ...engineering.tasks.map((item) => item.id),
  ].filter((id, index, all) => all.indexOf(id) !== index);
  const taskDependencyIssues = engineering.tasks.flatMap((task) => task.dependsOn.filter((dependency) => !taskIds.has(dependency)).map((dependency) => `${task.id} 依赖的 ${dependency} 不存在`));
  const traceRows = engineering.traceability;
  const tracedRequirementIds = new Set(traceRows.map((trace) => trace.requirementId));
  const duplicateTraceRows = traceRows.map((trace) => `${trace.requirementId}|${trace.featureId}|${trace.screenId}|${trace.apiId}|${trace.entityName}|${trace.taskId}`).filter((key, index, all) => all.indexOf(key) !== index);
  const referenceIds = new Set([
    ...project.decomposition.acceptanceCriteria.map((item) => item.id),
    ...project.decomposition.scenarios.map((item) => item.id),
    ...project.features.map((item) => item.id),
    ...project.prototype.map((item) => item.id),
    ...engineering.documents.map((item) => item.id),
    ...engineering.architectureDecisions.map((item) => item.id),
    ...engineering.frontend.map((item) => item.id),
    ...engineering.backend.map((item) => item.id),
    ...engineering.apiContracts.map((item) => item.id),
    ...engineering.dataEntities.map((item) => item.name),
    ...engineering.stateModels.map((item) => item.id),
    ...engineering.nonFunctionalRequirements.map((item) => item.id),
    ...engineering.security.map((item) => item.id),
    ...engineering.testing.cases.map((item) => item.id),
    ...engineering.tasks.map((item) => item.id),
  ]);
  const documentReferenceIssues = engineering.documents.flatMap((document) => document.sections.flatMap((section) => section.references.filter((reference) => !referenceIds.has(reference)).map((reference) => `${document.id}/${section.heading} 引用了不存在的 ${reference}`)));
  const documentSectionContents = engineering.documents.flatMap((document) => document.sections.map((section) => section.content.replace(/\s+/g, " ").trim()));
  const duplicateDocumentContents = documentSectionContents.filter((content, index, all) => all.indexOf(content) !== index);
  const documentFieldsComplete = engineering.documents.every((document) => completeStrings([document.id, document.title, document.type, document.version, document.audience, document.purpose]) && document.sections.length >= 5 && document.sections.every((section) => completeStrings([section.heading]) && completeDetailedStrings([section.content], 1, 80) && hasImplementationDetail(section.content) && completeDetailedStrings(section.checklist, 3, 3) && completeDetailedStrings(section.references, 1, 3)) && completeDetailedStrings(document.inputs) && completeDetailedStrings(document.outputs) && completeDetailedStrings(document.acceptance, 4, 12));
  const moduleFieldsComplete = [...engineering.frontend, ...engineering.backend].every((module) => completeStrings([module.id, module.name]) && hasModuleResponsibility(module.responsibility) && hasFailureHandling(module.failureHandling) && hasTestStrategy(module.testStrategy) && completeDetailedStrings(module.interfaces, 1, 3) && completeDetailedStrings(module.dependencies, 1, 3) && completeDetailedStrings(module.dataFlow, 2, 8));
  const apiFieldsComplete = engineering.apiContracts.every((api) => completeStrings([api.id, api.method, api.path]) && hasApiPurpose(api.purpose) && hasAuthPolicy(api.auth) && hasIdempotencyPolicy(api.idempotency) && hasTimeoutPolicy(api.timeout) && hasRetryPolicy(api.retryPolicy) && hasRateLimitPolicy(api.rateLimit) && hasApiExample(api.requestExample, api.request.fields.map((field) => field.name)) && hasApiExample(api.responseExample, api.response.fields.map((field) => field.name)) && hasApiExampleSchema(api.requestExample, api.request.fields) && hasApiExampleSchema(api.responseExample, api.response.fields) && hasSideEffectsDescription(api.sideEffects) && completeStrings([api.request.contentType, api.response.contentType, api.response.successStatus]) && unique(api.request.fields.map((field) => field.name)) && unique(api.response.fields.map((field) => field.name)) && api.request.fields.length >= engineeringContract.system.apiFieldCount && api.response.fields.length >= engineeringContract.system.apiFieldCount && api.request.fields.every((field) => completeStrings([field.name, field.type, field.example]) && hasFieldDescription(field.description)) && api.response.fields.every((field) => completeStrings([field.name, field.type, field.example]) && hasFieldDescription(field.description)) && unique(api.errors.map((error) => error.code)) && api.errors.length >= engineeringContract.system.apiErrorCount && api.errors.every((error) => completeStrings([error.code]) && hasErrorTrigger(error.when) && hasErrorDetail(error.response)));
  const dataFieldsComplete = engineering.dataEntities.every((entity) => completeStrings([entity.name, entity.primaryKey]) && hasEntityPurpose(entity.purpose) && hasRetentionPolicy(entity.retention) && unique(entity.fields.map((field) => field.name)) && entity.fields.length >= engineeringContract.system.entityFieldCount && entity.fields.every((field) => completeStrings([field.name, field.type, field.source]) && hasFieldDescription(field.description)) && completeDetailedStrings(entity.indexes, engineeringContract.system.entityIndexCount, 3) && completeDetailedStrings(entity.relationships, engineeringContract.system.entityRelationshipCount, 3) && completeDetailedStrings(entity.constraints, engineeringContract.system.entityConstraintCount, 8) && hasEntityLifecycleCoverage(entity.lifecycle));
  const stateFieldsComplete = engineering.stateModels.every((model) => completeStrings([model.id, model.name, model.initialState]) && completeStrings(model.states, engineeringContract.system.stateCount) && completeStrings(model.terminalStates) && model.transitions.length >= engineeringContract.system.stateTransitionCount && model.transitions.every((transition) => completeDetailedStrings([transition.from, transition.event, transition.to], 3, 2) && completeDetailedStrings([transition.guard, transition.sideEffect], 2, 8)));
  const testFieldsComplete = engineering.testing.cases.every((testCase) => completeStrings([testCase.id, testCase.title, testCase.type]) && completeDetailedStrings([testCase.expected, testCase.expectedEvidence, testCase.cleanup, testCase.automation], 4, 12) && completeDetailedStrings(testCase.preconditions, 2, 3) && completeDetailedStrings(testCase.steps, 3, 8) && completeDetailedStrings(testCase.testData, 2, 3));
  const environmentFieldsComplete = engineering.deployment.environments.every((environment) => completeStrings([environment.name, environment.purpose, environment.dataPolicy]) && completeStrings(environment.config, 1) && completeStrings(environment.dependencies, 1));
  const taskFieldsComplete = engineering.tasks.every((task) => completeStrings([task.id, task.title, task.type, task.assigneeRole, task.estimate, task.description, task.deliverable]) && completeDetailedStrings(task.acceptance, engineeringContract.operations.taskAcceptanceCount, 8) && completeDetailedStrings(task.definitionOfDone, engineeringContract.operations.taskDoneCount, 8));
  const traceFieldsComplete = traceRows.every((trace) => completeStrings([trace.requirementId, trace.featureId, trace.screenId, trace.apiId, trace.entityName, trace.taskId, trace.note]) && completeStrings(trace.testIds, 1) && ["covered", "to_confirm"].includes(trace.status));
  return stage("docs", "工程文档", [
    required(engineering.documents.length >= 12, "DOCS-COUNT", "正式文档完整", "开发前基线至少需要 12 份正式文档。", `${engineering.documents.length} 份正式文档`, "补充真实需求所需的标准文档，不要用空模板凑数。"),
    required(documentFieldsComplete, "DOCS-DOCUMENTS", "正式文档内容完整", "每份正式文档必须有定义、至少五个具体章节、检查清单、引用、输入、输出和完成条件。", "文档字段、章节、引用和完成条件扫描", "补全文档内容；不能用空模板、短句或重复段落凑数量。"),
    required(engineering.documents.every((document) => document.sections.every((section) => section.content.length >= 80 && section.references.length > 0)), "DOCS-DEPTH", "文档达到开发深度", "每个文档章节都必须包含足够的实现说明和真实 ID 引用，不能只写标题和口号。", "章节字数与引用扫描", "为每个章节补充输入、处理、输出、异常、边界、验证和引用 ID。"),
    required(engineering.documents.every((document) => document.sections.every((section) => hasImplementationDetail(section.content))), "DOCS-IMPLEMENTATION-DETAIL", "章节包含实现要素", "每个正式文档章节必须明确覆盖输入、处理、输出、异常、边界或验证等实现要素中的至少四类。", "章节实现要素扫描", "补充本章节的输入、处理、输出、异常、边界、权限、依赖、数据和验证说明。"),
    required(duplicateDocumentContents.length === 0, "DOCS-UNIQUE-CONTENT", "正式文档内容有区分", duplicateDocumentContents.length === 0 ? "正式文档章节正文没有重复套话。" : `发现 ${duplicateDocumentContents.length} 个重复章节正文`, "正式文档章节正文去重扫描", "按每份文档的主题重写章节内容，不能复制同一段通用说明凑数量。"),
    required(documentReferenceIssues.length === 0, "DOCS-REFERENCE", "文档引用无断链", documentReferenceIssues.length === 0 ? "正式文档章节引用均指向当前项目中的真实 ID。" : documentReferenceIssues.slice(0, 6).join("；"), "文档章节 references 与项目 ID 集合比对", "删除不存在的引用，或先补充对应的真实项目对象并同步文档版本。"),
    required(engineering.frontend.length >= engineeringContract.system.frontendCount && engineering.backend.length >= engineeringContract.system.backendCount, "DOCS-MODULES", "前后端模块完整", "前端和后端模块必须有可分工的边界。", `${engineering.frontend.length} 个前端模块，${engineering.backend.length} 个后端模块`, "补充模块职责、接口、依赖和失败处理。"),
    required(moduleFieldsComplete, "DOCS-MODULE-CONTENT", "模块契约完整", "每个模块必须有职责、接口、依赖、数据流、失败处理和测试策略。", "前后端模块字段扫描", "补全模块接口、依赖、数据流、失败处理和测试策略，不要只保留模块名称。"),
    required(engineering.apiContracts.length >= engineeringContract.system.apiCount && engineering.apiContracts.every((api) => api.request.fields.length >= engineeringContract.system.apiFieldCount && api.response.fields.length >= engineeringContract.system.apiFieldCount && api.errors.length >= engineeringContract.system.apiErrorCount && hasApiPurpose(api.purpose) && hasAuthPolicy(api.auth) && hasIdempotencyPolicy(api.idempotency) && hasTimeoutPolicy(api.timeout) && hasRetryPolicy(api.retryPolicy) && hasRateLimitPolicy(api.rateLimit) && hasApiExample(api.requestExample, api.request.fields.map((field) => field.name)) && hasApiExample(api.responseExample, api.response.fields.map((field) => field.name)) && hasSideEffectsDescription(api.sideEffects)), "DOCS-API", "API 契约完整", "每个 API 必须有请求、响应、错误、幂等、超时、重试、限流和请求响应示例设计。", `${engineering.apiContracts.length} 个 API`, "补全接口字段、错误码、幂等、超时、重试、限流、示例和副作用说明。"),
    required(apiFieldsComplete, "DOCS-API-DETAIL", "API 字段完整", "接口字段、错误项和接口级策略不能有空值。", "API 请求/响应/错误字段扫描", "补全每个字段的类型、描述、示例和错误响应。"),
    required(engineering.dataEntities.length >= engineeringContract.system.entityCount && engineering.dataEntities.every((entity) => hasEntityPurpose(entity.purpose) && entity.fields.length >= engineeringContract.system.entityFieldCount && entity.indexes.length >= engineeringContract.system.entityIndexCount && entity.relationships.length >= engineeringContract.system.entityRelationshipCount && entity.constraints.length >= engineeringContract.system.entityConstraintCount && hasEntityLifecycleCoverage(entity.lifecycle) && hasRetentionPolicy(entity.retention)), "DOCS-DATA", "数据模型完整", "每个数据实体必须有字段、索引、关系、约束、完整生命周期和留存规则。", `${engineering.dataEntities.length} 个数据实体`, "补全数据约束、创建到终态的生命周期、关系和删除/留存规则。"),
    required(dataFieldsComplete, "DOCS-DATA-DETAIL", "数据字段完整", "数据实体及字段必须有用途、主键、类型、描述、来源和留存信息。", "数据实体字段扫描", "补全数据字段定义，不得用未知事实冒充已有数据。"),
    required(engineering.stateModels.length >= engineeringContract.system.stateModelCount && stateFieldsComplete, "DOCS-STATE", "状态模型完整", "状态模型必须有初始状态、至少四个状态、终止状态、转换事件、条件和副作用。", `${engineering.stateModels.length} 个状态模型`, "补全状态机、终止条件和异常状态处理。"),
    required(engineering.nonFunctionalRequirements.length >= engineeringContract.system.nonFunctionalRequirementCount && engineering.nonFunctionalRequirements.every((item) => completeStrings([item.id, item.requirement, item.target, item.verification]) && hasNfrCategory(item.category)), "DOCS-NFR", "非功能需求完整", "性能、安全、可靠性和可维护性等非功能目标必须可验证。", `${engineering.nonFunctionalRequirements.length} 条 NFR`, "补充简洁分类标签以及带目标和验证方式的非功能需求。"),
    required(engineering.aiPlan.length >= engineeringContract.quality.aiPlanCount && completeStrings(engineering.aiPlan), "DOCS-AI", "AI 方案完整", "AI 使用边界、输入输出和评估策略必须明确。", `${engineering.aiPlan.length} 条 AI 方案`, "补充模型调用、结构化输出、重试、成本和人工接管设计。"),
    required(engineering.security.length >= engineeringContract.quality.securityCount && engineering.security.every((item) => completeStrings([item.id, item.area, item.control, item.verification])), "DOCS-SECURITY", "安全控制完整", "身份、权限、密钥、数据、审计和模型安全控制必须可验证。", `${engineering.security.length} 个安全控制`, "补充安全控制及其验证方式。"),
    required(engineering.testing.cases.length >= engineeringContract.quality.testingCaseCount && engineering.testing.levels.length >= engineeringContract.quality.testingLevelCount && engineering.testing.entryCriteria.length >= engineeringContract.quality.testingEntryCount && engineering.testing.exitCriteria.length >= engineeringContract.quality.testingExitCount && engineering.testing.evaluation.length >= engineeringContract.quality.testingEvaluationCount && engineering.testing.strategy.length >= 32, "DOCS-TEST", "测试设计完整", "测试层级、进入/退出条件、评估规则和测试用例必须足够执行。", `${engineering.testing.cases.length} 个测试用例`, "补充可执行测试用例、证据、测试数据和质量门禁。"),
    required(testFieldsComplete, "DOCS-TEST-DETAIL", "测试用例完整", "每个测试用例必须有前置条件、具体步骤、预期结果、证据、测试数据、清理方式和自动化建议。", "测试用例字段扫描", "补全测试步骤、预期证据、测试数据、清理方式和自动化建议；不能把建议写成已执行结果。"),
    required(engineering.deployment.environments.length >= engineeringContract.operations.environmentCount && engineering.deployment.configuration.length >= engineeringContract.operations.configurationCount && engineering.deployment.pipeline.length >= engineeringContract.operations.pipelineCount && engineering.deployment.observability.length >= engineeringContract.operations.observabilityCount && engineering.deployment.rollback.length >= engineeringContract.operations.rollbackCount && engineering.deployment.backupAndRecovery.length >= engineeringContract.operations.backupCount && engineering.deployment.incidentResponse.length >= engineeringContract.operations.incidentCount, "DOCS-OPS", "部署运维完整", "至少需要开发、测试、生产环境以及发布、监控、备份、回滚和事故响应设计。", `${engineering.deployment.environments.length} 个环境`, "补充环境、配置、发布、监控、备份、回滚和事故响应。"),
    required(environmentFieldsComplete, "DOCS-OPS-DETAIL", "环境定义完整", "每个环境必须有用途、配置、依赖和数据策略。", "环境矩阵字段扫描", "补全环境配置和数据策略，未知内容标记待确认。"),
    required(engineering.traceability.length >= engineeringContract.operations.traceCount && traceIssues.length === 0, "DOCS-TRACE", "追踪矩阵无断链", traceIssues.length === 0 ? "所有追踪关系都引用了真实 ID。" : `存在断链：${traceIssues.slice(0, 6).join("；")}`, `${engineering.traceability.length} 条追踪关系`, "只引用已经存在的需求、功能、页面、API、实体、测试和任务 ID。"),
    required(referenceIssues.length === 0, "DOCS-CROSS-REFERENCE", "工程引用语义闭环", referenceIssues.length === 0 ? "追踪矩阵不仅引用真实 ID，且关系与功能声明一致。" : formatCrossReferenceIssues(referenceIssues), "工程对象、需求关系和追踪矩阵的语义一致性扫描", "修复 traceability 中与功能 requirementIds、页面 featureIds 不一致的关系，并补齐 API、实体、测试和任务覆盖。"),
    required(traceFieldsComplete, "DOCS-TRACE-DETAIL", "追踪行字段完整", "每条追踪关系必须有完整的稳定 ID、测试引用、状态和备注。", "追踪矩阵字段扫描", "补全追踪关系，且只引用真实 ID。"),
    required(duplicateTraceRows.length === 0, "DOCS-TRACE-UNIQUE", "追踪关系无重复", duplicateTraceRows.length === 0 ? "追踪矩阵没有重复关系。" : `重复关系：${duplicateTraceRows.slice(0, 5).join("；")}`, "追踪关系唯一性扫描", "合并重复追踪行，避免同一关系被重复解释。"),
    required([...featureIds].every((id) => traceRows.some((trace) => trace.featureId === id)) && [...screenIds].every((id) => traceRows.some((trace) => trace.screenId === id)) && [...requirementIds].every((id) => tracedRequirementIds.has(id)), "DOCS-TRACE-COVERAGE", "追踪覆盖完整", "每个 MVP 功能、原型页面和验收标准都必须出现在追踪矩阵。", "功能、页面和需求覆盖扫描", "为每个真实功能、页面和验收标准建立追踪关系；不能使用不存在的 ID。"),
    required(duplicateIds.length === 0 && duplicateApiPaths.length === 0, "DOCS-UNIQUE", "工程 ID 与 API 唯一", duplicateIds.length === 0 && duplicateApiPaths.length === 0 ? "工程对象 ID 和 API 方法/路径均唯一。" : `重复项：${[...duplicateIds, ...duplicateApiPaths].join("；")}`, "工程对象和 API 唯一性扫描", "重新编号或合并重复契约，并同步所有引用。"),
    required(stateIssues.length === 0 && taskDependencyIssues.length === 0 && !hasTaskCycle(project), "DOCS-GRAPH", "状态和任务依赖无环", stateIssues.length === 0 && taskDependencyIssues.length === 0 && !hasTaskCycle(project) ? "状态转换和任务依赖图通过检查。" : `图关系错误：${[...stateIssues, ...taskDependencyIssues].slice(0, 6).join("；") || "任务依赖存在环"}`, "状态机和任务依赖图扫描", "修正状态转换起止值、补齐依赖 ID，或解除任务循环依赖。"),
    required(engineering.tasks.length >= engineeringContract.operations.taskCount, "DOCS-TASKS", "实施任务完整", "开发前必须有可分工的实施任务。", `${engineering.tasks.length} 个任务`, "补充实现、测试、部署和交付任务；不要用空任务凑数。"),
    required(taskFieldsComplete, "DOCS-TASK-DETAIL", "实施任务字段完整", "每个任务必须有负责角色、工作量、交付物、依赖、至少三个验收条件和完成定义。", "实施任务字段扫描", "补全任务定义、验收条件和完成定义，不要编造已分配的负责人或已完成状态。"),
    warning(engineering.architectureDecisions.every((item) => item.status !== "accepted" || item.consequences.length > 0), "DOCS-ADR", "架构决策有影响说明", "ADR 已接受时必须保留决策后果和评审依据。", "ADR 状态和影响扫描", "补充 ADR 评审记录，或保持待确认状态。"),
  ]);
}

export function auditProject(project: Project, revisionCount = 0): DevelopmentReadiness {
  const stages = [
    auditRequirementStage(project),
    auditBriefStage(project),
    auditUsersStage(project),
    auditFlowStage(project),
    auditMvpStage(project),
    auditPrototypeStage(project),
    auditTechStage(project),
    auditEngineeringStage(project),
  ];
  const issues = stages.flatMap((item) => item.checks.filter((checkItem) => checkItem.status !== "pass"));
  const score = Math.round(stages.reduce((total, item) => total + item.score, 0) / stages.length);
  const hasFailures = issues.some((item) => item.status === "fail");
  const status = hasFailures ? "blocked" : score >= READINESS_THRESHOLD ? "ready" : "needs_revision";
  return {
    score,
    threshold: READINESS_THRESHOLD,
    status,
    summary: status === "ready"
      ? "自动化开发准入检查通过；仍需项目相关方完成最终评审和确认。"
      : status === "blocked"
        ? "存在阻断项，不能进入开发；系统应先修订对应阶段并重新审计。"
        : "当前结果接近开发准入标准，但仍需修订警告项后重新审计。",
    revisionCount,
    auditedAt: new Date().toISOString(),
    stages,
    issues,
  };
}
