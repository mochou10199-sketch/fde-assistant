import { createDeliveryFiles } from "./delivery-files";
import { projectDeliveryBlockers } from "./delivery-review";
import { createEngineeringArtifacts } from "./engineering-artifacts";
import type { Project } from "./project-types";

export type MarkdownFile = {
  path: string;
  content: string;
};

const NOT_PROVIDED = "未提供，待确认";
const DEFAULT_STATUS = "模型生成（基于客户输入，待确认）";

function value(input: string | undefined | null) {
  return input?.trim() || NOT_PROVIDED;
}

function list(items: readonly string[]) {
  return items.length > 0 ? items.map((item) => `- ${value(item)}`).join("\n") : `- ${NOT_PROVIDED}`;
}

function numberedList(items: readonly string[]) {
  return items.length > 0 ? items.map((item, index) => `${index + 1}. ${value(item)}`).join("\n") : `1. ${NOT_PROVIDED}`;
}

function labeledList(label: string, items: readonly string[]) {
  return `**${label}**\n\n${list(items)}`;
}

function inline(input: string | undefined | null) {
  return value(input).replace(/[\r\n]+/g, " ").replace(/\|/g, "\\|");
}

function table(headers: readonly string[], rows: readonly (readonly string[])[]) {
  const head = `| ${headers.join(" | ")} |`;
  const separator = `| ${headers.map(() => "---").join(" | ")} |`;
  const body = rows.length > 0 ? rows.map((row) => `| ${row.map(inline).join(" | ")} |`).join("\n") : `| ${headers.map(() => NOT_PROVIDED).join(" | ")} |`;
  return [head, separator, body].join("\n");
}

function slug(input: string, fallback: string) {
  const normalized = input.trim().replace(/[^\p{Letter}\p{Number}_.-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "");
  return (normalized || fallback).slice(0, 96);
}

function safePathSegment(input: string, fallback: string) {
  return slug(input, fallback).replace(/\.\.+/g, ".").replace(/^\.+|\.+$/g, "") || fallback;
}

function safeExportPath(input: string) {
  const normalized = input.replaceAll("\\", "/");
  const parts = normalized.split("/");
  if (!normalized || normalized.startsWith("/") || parts.some((part) => !part || part === "." || part === ".." || !/^[\p{Letter}\p{Number}_.-]+$/u.test(part))) {
    throw new Error("导出文件路径不安全。");
  }
  return normalized;
}

function statusLine(project: Project) {
  return project.provenance?.label || DEFAULT_STATUS;
}

function generatedAt(project: Project) {
  return project.provenance?.generatedAt || NOT_PROVIDED;
}

function documentHeader(project: Project, title: string, id: string, source: string) {
  return [
    `# ${title}`,
    "",
    `> 文档编号：${id}`,
    `> 文档状态：${statusLine(project)}`,
    `> 生成时间：${generatedAt(project)}`,
    `> 数据来源：${source}`,
    "",
    "> 数据边界：本文档只记录客户本次输入、模型结构化输出和明确的文档关联。未知内容不会被当作已经发生的业务事实；所有“待确认”项必须经过项目相关方评审。",
    "",
  ].join("\n");
}

function subsection(title: string, content: string) {
  return [`## ${title}`, "", content.trim(), ""].join("\n");
}

function actorTable(project: Project) {
  return table(
    ["角色", "职责", "需求", "依据"],
    project.decomposition.actors.map((actor) => [actor.name, actor.role, actor.needs, actor.evidence]),
  );
}

function scenarioSections(project: Project) {
  if (project.decomposition.scenarios.length === 0) return `- ${NOT_PROVIDED}`;
  return project.decomposition.scenarios.map((scenario) => [
    `### ${scenario.id} ${scenario.title}`,
    "",
    `- 执行角色：${value(scenario.actor)}`,
    `- 触发：${value(scenario.trigger)}`,
    `- 前置：${value(scenario.precondition)}`,
    `- 成功结果：${value(scenario.success)}`,
    "",
    "**主流程**",
    numberedList(scenario.steps),
    "",
    "**异常、空数据、失败和人工接管**",
    list(scenario.exceptions),
    "",
  ].join("\n")).join("\n");
}

function acceptanceTable(project: Project) {
  return table(
    ["编号", "验收条件", "验证方式"],
    project.decomposition.acceptanceCriteria.map((item) => [item.id, item.criterion, item.verification]),
  );
}

function renderDecomposition(project: Project) {
  return documentHeader(project, "01 需求拆解", "STAGE-01", "客户原始想法与模型需求拆解结果")
    + subsection("1. 原始输入", `> ${value(project.idea)}`)
    + subsection("2. 已明确事实", list(project.decomposition.facts))
    + subsection("3. 目标拆解", value(project.decomposition.goal))
    + subsection("4. 参与角色", actorTable(project))
    + subsection("5. 使用场景", scenarioSections(project))
    + subsection("6. 输入与输出", `**输入**\n\n${list(project.decomposition.inputs)}\n\n**输出**\n\n${list(project.decomposition.outputs)}`)
    + subsection("7. 假设、约束与开放问题", `**待验证假设**\n\n${list(project.decomposition.assumptions)}\n\n**约束条件**\n\n${list(project.decomposition.constraints)}\n\n**开放问题**\n\n${list(project.decomposition.openQuestions)}`)
    + subsection("8. 可测试验收标准", acceptanceTable(project))
    + subsection("9. 范围外事项", list(project.decomposition.outOfScope))
    + subsection("10. 阶段通过条件", list([
      "客户明确提供的事实、模型推断和待确认项已区分。",
      "至少一个正常场景和异常/人工接管路径可以被复述。",
      "所有开放问题已分配给项目相关方确认；未确认前不得作为实现事实。",
    ]));
}

function renderBrief(project: Project) {
  return documentHeader(project, "02 项目说明", "STAGE-02", "需求拆解结果与客户原始想法")
    + subsection("1. 一句话价值主张", value(project.oneLiner))
    + subsection("2. 要解决的问题", value(project.brief.problem))
    + subsection("3. 解决方案假设", value(project.brief.solution))
    + subsection("4. 第一阶段目标", value(project.brief.goal))
    + subsection("5. 边界与原则", value(project.brief.constraints))
    + subsection("6. 与需求拆解的关系", `本阶段引用需求目标：${value(project.decomposition.goal)}\n\n本阶段不得新增未经需求拆解记录的业务事实。`)
    + subsection("7. 阶段验收", list([
      "问题、方案、目标和边界可以被产品、设计和研发共同评审。",
      "解决方案仍以假设表达，不能被误认为已验证的市场或业务结论。",
      "项目相关方能够指出需要修改的字段和对应的开放问题。",
    ]));
}

function renderUsers(project: Project) {
  return documentHeader(project, "03 目标用户", "STAGE-03", "需求拆解中的参与角色与模型用户设计")
    + subsection("1. 用户清单", table(
      ["用户", "角色", "场景描述", "核心任务", "痛点", "成功信号", "依据", "主要用户"],
      project.users.map((user) => [user.name, user.role, user.description, user.jobs.join("；"), user.painPoints.join("；"), user.successSignals.join("；"), user.evidence, user.primary ? "是" : "否"]),
    ))
    + subsection("2. 角色依据", actorTable(project))
    + subsection("3. 用户需求边界", `用户需求必须能追溯到需求拆解中的角色、场景或客户输入。当前用户设计中的未确认内容：\n\n${list(project.decomposition.openQuestions)}`)
    + subsection("4. 阶段验收", list([
      "主要用户和协作用户已经区分。",
      "每个用户都有明确任务和使用场景，而不是只有人口画像。",
      "用户描述中的假设已经与客户确认项分开。",
    ]));
}

function renderFlow(project: Project) {
  return documentHeader(project, "04 核心流程", "STAGE-04", "模型核心流程设计与需求场景")
    + subsection("1. 主流程总览", table(
      ["顺序", "步骤", "执行角色", "页面", "输入", "系统动作", "输出", "异常"],
      project.flow.map((step, index) => [String(index + 1), `${step.title}：${step.description}`, step.actor, step.screenId, step.inputs.join("；"), step.systemActions.join("；"), step.outputs.join("；"), step.exceptions.join("；")]),
    ))
    + subsection("2. 步骤实施说明", project.flow.map((step, index) => [
      `### ${index + 1}. ${step.title}`,
      "",
      `- 执行角色：${value(step.actor)}`,
      `- 页面 ID：${value(step.screenId)}`,
      labeledList("前置条件", step.preconditions),
      labeledList("输入", step.inputs),
      labeledList("系统动作", step.systemActions),
      labeledList("输出", step.outputs),
      labeledList("异常、空数据和恢复", step.exceptions),
      "",
    ].join("\n")).join("\n"))
    + subsection("3. 场景流程", scenarioSections(project))
    + subsection("4. 页面和系统行为要求", list([
      "正常路径必须能从输入开始走到可观察的成功结果。",
      "空数据时显示真实的空状态，不使用示例项目填充。",
      "加载时显示当前阶段，失败时保留输入并给出可执行的重试或人工接管动作。",
      "流程中涉及的页面、接口、数据和测试必须在工程追踪矩阵中建立 ID 关联。",
    ]))
    + subsection("5. 阶段验收", table(
      ["检查项", "验证方式"],
      [
        ["主流程步骤完整", "按用户故事执行端到端走查"],
        ["异常路径可处理", "模拟超时、空数据、服务错误和用户中断"],
        ["跨文档关联存在", "检查页面、API、数据、测试和任务 ID"],
      ],
    ));
}

function featureDocPath(feature: Project["features"][number]) {
  return `../features/${safePathSegment(feature.id, "feature")}-${slug(feature.title, "feature")}.md`;
}

function renderMvp(project: Project) {
  return documentHeader(project, "05 MVP 功能", "STAGE-05", "模型功能清单与客户确认边界")
    + subsection("1. MVP 范围原则", "MVP 只用于验证核心用户价值；优先级是模型建议，不是已批准排期。每项功能的详细设计位于独立功能文档中。")
    + subsection("2. 功能清单", table(
      ["编号", "功能", "优先级", "用户故事", "说明", "用户价值", "详细文档"],
      project.features.map((feature) => [feature.id, feature.title, feature.priority, feature.userStory, feature.description, feature.value, `[打开功能文档](${featureDocPath(feature)})`]),
    ))
    + subsection("3. 功能设计摘要", project.features.map((feature) => [
      `### ${feature.id} ${feature.title}`,
      "",
      `- 用户故事：${value(feature.userStory)}`,
      labeledList("前置条件", feature.preconditions),
      labeledList("验收标准", feature.acceptanceCriteria),
      labeledList("业务规则", feature.businessRules),
      labeledList("边界情况", feature.edgeCases),
      labeledList("依赖", feature.dependencies),
      "",
    ].join("\n")).join("\n"))
    + subsection("4. 需求范围边界", `**范围外事项**\n\n${list(project.decomposition.outOfScope)}\n\n**仍待确认的问题**\n\n${list(project.decomposition.openQuestions)}`)
    + subsection("5. 阶段验收", list([
      "每个 MVP 功能都有唯一功能 ID。",
      "每个功能有独立 Markdown 文档，并能引用需求、原型、API、数据、测试和任务 ID。",
      "P0/P1/P2 仅表示建议优先级，客户确认前不得视为排期承诺。",
    ]));
}

function renderPrototype(project: Project) {
  return documentHeader(project, "06 可点击原型", "STAGE-06", "模型原型规格与核心流程")
    + subsection("1. 原型定位", "这是用于验证任务流程的交互草图，不代表已经上线的真实产品，也不代表视觉设计已经批准。")
    + subsection("2. 页面清单", table(
      ["页面 ID", "标签", "标题", "路由", "页面目的", "主操作"],
      project.prototype.map((screen) => [screen.id, screen.label, screen.title, screen.route, screen.description, screen.cta]),
    ))
    + subsection("3. 页面级实现规格", project.prototype.map((screen) => [
      `### ${screen.id} ${screen.title}`,
      "",
      `- 路由：${value(screen.route)}`,
      labeledList("布局区域", screen.layout),
      labeledList("组件", screen.components),
      labeledList("状态", screen.states),
      labeledList("交互", screen.interactions),
      labeledList("数据绑定", screen.dataBindings),
      labeledList("无障碍", screen.accessibility),
      "",
    ].join("\n")).join("\n"))
    + subsection("4. 每个页面必须实现的状态", table(
      ["状态", "要求"],
      [
        ["正常", "展示与当前真实项目数据对应的内容"],
        ["空数据", "明确说明暂无数据，不使用演示内容"],
        ["加载", "说明当前正在处理的阶段"],
        ["失败", "展示真实错误原因，并提供重试、返回或人工接管"],
        ["中断", "保留用户已经输入或确认的内容"],
      ],
    ))
    + subsection("5. 阶段验收", list([
      "页面能从核心流程中的任务出发，而不是从装饰性页面出发。",
      "每个主操作都有成功、失败和不可用条件。",
      "页面 ID 可以在需求追踪矩阵和功能 Markdown 中被引用。",
    ]));
}

function renderTech(project: Project) {
  return documentHeader(project, "07 技术可行性", "STAGE-07", "模型技术结论与系统设计建议")
    + subsection("1. 结论", `${value(project.tech.conclusion)}\n\n${value(project.tech.summary)}\n\n模型评估分数：${project.tech.score}（这是模型建议分数，不是外部测量结果）`)
    + subsection("2. 推荐技术栈", list(project.tech.stack))
    + subsection("3. 系统分层", table(
      ["模块", "职责", "主模块"],
      project.tech.architecture.map((item) => [item.title, item.description, item.primary ? "是" : "否"]),
    ))
    + subsection("4. 主要风险", list(project.tech.risks))
    + subsection("5. 技术假设", list(project.tech.assumptions))
    + subsection("6. 可行性验证计划", numberedList(project.tech.verificationPlan))
    + subsection("7. 运维注意事项", list(project.tech.operationalNotes))
    + subsection("8. 需验证的工程问题", list([
      "模型服务的实际可用模型名称、额度、延迟和结构化输出能力待确认。",
      "生产环境的认证、租户隔离、数据留存和删除策略待确认。",
      "容量目标、成本上限、RPO/RTO 和上线门槛待确认。",
    ]))
    + subsection("9. 阶段验收", list([
      "技术结论明确表达为建议或有条件可行，而不是已完成验证。",
      "每个主要技术风险都有验证方式或下一步任务。",
      "接口、数据、状态、测试和部署设计可以进入工程文档阶段。",
    ]));
}

function renderEngineering(project: Project) {
  const engineering = project.engineering;
  return documentHeader(project, "08 工程文档", "STAGE-08", "工程文档注册表、系统设计和交付设计")
    + subsection("0. 开发准入审查", project.readiness
      ? `自动化评分：${project.readiness.score}/${project.readiness.threshold}\n\n审查状态：${project.readiness.status === "ready" ? "自动检查通过，待人工评审" : project.readiness.status === "blocked" ? "存在阻断项，不得开发" : "需要修订后重新审查"}\n\n${project.readiness.summary}\n\n审查轮次：${project.readiness.revisionCount}`
      : "尚未完成开发准入审查；本项目不能被标记为可开发。")
    + subsection("1. 正式文档注册表", table(
      ["编号", "文档", "类型", "版本", "状态", "单独文件"],
      engineering.documents.map((doc) => [doc.id, doc.title, doc.type, doc.version, doc.status === "draft" ? "草案" : "待确认", `../engineering/${safePathSegment(doc.id, "document")}-${slug(doc.title, "document")}.md`]),
    ))
    + subsection("2. 建议项目目录", list(engineering.directory))
    + subsection("3. 架构决策记录", table(
      ["编号", "决策", "状态", "影响"],
      engineering.architectureDecisions.map((item) => [item.id, item.decision, item.status, item.consequences.join("；")]),
    ))
    + subsection("4. 系统设计摘要", `- 前端模块：${engineering.frontend.length} 个\n- 后端模块：${engineering.backend.length} 个\n- API 契约：${engineering.apiContracts.length} 个\n- 数据实体：${engineering.dataEntities.length} 个\n- 状态模型：${engineering.stateModels.length} 个\n- 非功能需求：${engineering.nonFunctionalRequirements.length} 个`)
    + subsection("5. 质量与交付摘要", `- AI 方案条目：${engineering.aiPlan.length} 个\n- 安全控制：${engineering.security.length} 个\n- 测试用例：${engineering.testing.cases.length} 个\n- 部署环境：${engineering.deployment.environments.length} 个\n- 开发任务：${engineering.tasks.length} 个\n- 需求追踪关系：${engineering.traceability.length} 条`)
    + subsection("6. 文档一致性规则", list([
      "需求、功能、页面、API、数据、测试和任务之间只通过稳定 ID 关联。",
      "引用不存在的 ID 视为文档错误，不能用标题相似或猜测关系替代。",
      "任何一份文档修改后，必须检查需求追踪矩阵、测试用例和任务验收条件。",
      "正式开发前，所有待确认项必须由项目相关方形成新的已批准版本。",
    ]));
}

function featureTrace(project: Project, featureId: string) {
  return project.engineering.traceability.filter((item) => item.featureId === featureId);
}

function renderFeature(project: Project, feature: Project["features"][number]) {
  const traces = featureTrace(project, feature.id);
  const requirementIds = traces.map((trace) => trace.requirementId);
  const requirementRows = project.decomposition.acceptanceCriteria.filter((item) => requirementIds.includes(item.id));
  const screenIds = [...new Set(traces.map((trace) => trace.screenId))];
  const apiIds = [...new Set(traces.map((trace) => trace.apiId))];
  const entityNames = [...new Set(traces.map((trace) => trace.entityName))];
  const taskIds = [...new Set(traces.map((trace) => trace.taskId))];
  const testIds = [...new Set(traces.flatMap((trace) => trace.testIds))];
  const screens = project.prototype.filter((screen) => screenIds.includes(screen.id));
  const apis = project.engineering.apiContracts.filter((api) => apiIds.includes(api.id));
  const entities = project.engineering.dataEntities.filter((entity) => entityNames.includes(entity.name));
  const tasks = project.engineering.tasks.filter((task) => taskIds.includes(task.id));
  const tests = project.engineering.testing.cases.filter((testCase) => testIds.includes(testCase.id));
  const links = traces.length > 0 ? table(
    ["需求", "页面", "API", "实体", "测试", "任务", "状态"],
    traces.map((trace) => [trace.requirementId, trace.screenId, trace.apiId, trace.entityName, trace.testIds.join("、"), trace.taskId, trace.status === "covered" ? "已覆盖" : "待确认"]),
  ) : `- ${NOT_PROVIDED}：需求追踪矩阵尚未建立 ${feature.id} 的关联，禁止自行推断。`;
  const requirementContent = requirementRows.length > 0
    ? table(["编号", "验收标准", "验证方式"], requirementRows.map((item) => [item.id, item.criterion, item.verification]))
    : `- ${NOT_PROVIDED}：当前没有可通过 ID 关联到本功能的需求验收标准。`;
  const screenContent = screens.length > 0
    ? screens.map((screen) => [
      `### ${screen.id} ${screen.title}`,
      "",
      `- 路由：${screen.route}`,
      `- 页面目的：${screen.description}`,
      `- 主操作：${screen.cta}`,
      labeledList("布局区域", screen.layout),
      labeledList("组件", screen.components),
      labeledList("状态", screen.states),
      labeledList("交互", screen.interactions),
      labeledList("数据绑定", screen.dataBindings),
      labeledList("无障碍", screen.accessibility),
    ].join("\n\n")).join("\n\n")
    : `- ${NOT_PROVIDED}：当前没有可通过 ID 关联到本功能的原型页面。`;
  const apiContent = apis.length > 0
    ? apis.map((api) => [
      `### ${api.id} ${api.method} ${api.path}`,
      "",
      api.purpose,
      "",
      `- 认证与权限：${api.auth}`,
      `- 幂等策略：${api.idempotency}`,
      `- 超时策略：${api.timeout}`,
      `- 重试策略：${api.retryPolicy}`,
      `- 限流策略：${api.rateLimit}`,
      "",
      "**请求字段**",
      "",
      table(["字段", "类型", "必填", "描述", "示例"], api.request.fields.map((field) => [field.name, field.type, field.required ? "是" : "否", field.description, field.example])),
      "",
      "**成功响应字段**",
      "",
      table(["字段", "类型", "必返", "描述", "示例"], api.response.fields.map((field) => [field.name, field.type, field.required ? "是" : "否", field.description, field.example])),
      "",
      "**错误契约**",
      "",
      table(["错误码", "发生条件", "响应"], api.errors.map((error) => [error.code, error.when, error.response])),
      "",
      "请求示例：",
      "",
      "```json",
      api.requestExample,
      "```",
      "",
      "响应示例：",
      "",
      "```json",
      api.responseExample,
      "```",
      "",
      `副作用：${api.sideEffects}`,
    ].join("\n")).join("\n\n")
    : `- ${NOT_PROVIDED}：当前没有可通过 ID 关联到本功能的 API。`;
  const entityContent = entities.length > 0
    ? entities.map((entity) => [
      `### ${entity.name}`,
      "",
      entity.purpose,
      "",
      `主键：${entity.primaryKey}`,
      "",
      table(["字段", "类型", "必填", "描述", "来源"], entity.fields.map((field) => [field.name, field.type, field.required ? "是" : "否", field.description, field.source])),
      "",
      labeledList("索引", entity.indexes),
      "",
      labeledList("关系", entity.relationships),
      "",
      labeledList("约束", entity.constraints),
      "",
      labeledList("生命周期", entity.lifecycle),
      "",
      `留存与删除：${entity.retention}`,
    ].join("\n")).join("\n\n")
    : `- ${NOT_PROVIDED}：当前没有可通过 ID 关联到本功能的数据实体。`;
  const testContent = tests.length > 0
    ? tests.map((testCase) => [
      `### ${testCase.id} ${testCase.title}`,
      "",
      `- 类型/优先级：${testCase.type} / ${testCase.priority}`,
      "",
      labeledList("前置条件", testCase.preconditions),
      "",
      numberedList(testCase.steps),
      "",
      `预期结果：${testCase.expected}`,
      "",
      `预期证据：${testCase.expectedEvidence}`,
      "",
      labeledList("测试数据", testCase.testData),
      "",
      `清理方式：${testCase.cleanup}`,
      "",
      `自动化：${testCase.automation}`,
    ].join("\n")).join("\n\n")
    : `- ${NOT_PROVIDED}：当前没有可通过 ID 关联到本功能的测试用例。`;
  const taskContent = tasks.length > 0
    ? tasks.map((task) => [
      `### ${task.id} ${task.title}`,
      "",
      `- 类型/优先级：${task.type} / ${task.priority}`,
      `- 负责角色：${task.assigneeRole}`,
      `- 工作量：${task.estimate}`,
      `- 依赖：${task.dependsOn.join("；") || "无"}`,
      "",
      `任务说明：${task.description}`,
      "",
      `交付物：${task.deliverable}`,
      "",
      labeledList("验收条件", task.acceptance),
      "",
      labeledList("完成定义", task.definitionOfDone),
    ].join("\n")).join("\n\n")
    : `- ${NOT_PROVIDED}：当前没有可通过 ID 关联到本功能的开发任务。`;

  return documentHeader(project, `${feature.id} ${feature.title}`, feature.id, "MVP 功能清单与需求追踪矩阵")
    + subsection("1. 功能概要", `- 功能名称：${value(feature.title)}\n- 优先级：${value(feature.priority)}（建议值，待确认）\n- 功能说明：${value(feature.description)}\n- 用户价值：${value(feature.value)}`)
    + subsection("2. 用户故事、前置和业务规则", `**用户故事**\n\n${value(feature.userStory)}\n\n${labeledList("前置条件", feature.preconditions)}\n\n${labeledList("业务规则", feature.businessRules)}\n\n${labeledList("边界情况", feature.edgeCases)}\n\n${labeledList("实现依赖", feature.dependencies)}`)
    + subsection("3. 需求与功能验收", `${requirementContent}\n\n**功能级验收标准**\n\n${list(feature.acceptanceCriteria)}`)
    + subsection("4. 跨文档追踪", links)
    + subsection("5. 原型与交互", screenContent)
    + subsection("6. API 接口", apiContent)
    + subsection("7. 数据实体", entityContent)
    + subsection("8. 失败、空数据和人工接管", list([
      "正常路径：按关联流程、页面和接口逐步执行；每个输入和输出都必须能够在测试证据中观察到。",
      "空数据：明确显示暂无真实数据，禁用依赖数据的操作，并保留重新加载入口，不使用示例记录填充。",
      "失败：根据 API 错误码显示可理解原因，保留用户输入和当前版本，区分可重试错误与需要人工接管的错误。",
      "中断：恢复后重新读取服务端版本和状态，使用版本号或事件序列拒绝过期响应，不依据前端假设恢复。",
    ]))
    + subsection("9. 测试用例", testContent)
    + subsection("10. 开发任务", taskContent)
    + subsection("11. 功能完成定义", list([
      "功能级需求、原型、接口、数据、测试和任务关联已经通过 ID 校验。",
      "正常、空数据、加载、失败、中断和人工接管路径均有可执行验收。",
      "P0/P1 缺陷为 0，关联测试通过，客户或产品负责人完成确认。",
      "所有未建立关联或未确认的内容仍保留待确认状态。",
    ]));
}

function renderFormalEngineeringDocument(project: Project, document: Project["engineering"]["documents"][number]) {
  return documentHeader(project, `${document.id} ${document.title}`, document.id, "工程文档注册表与模型结构化输出")
    + subsection("1. 文档定义", `- 类型：${value(document.type)}\n- 版本：${value(document.version)}\n- 适用读者：${value(document.audience)}\n- 文档目的：${value(document.purpose)}\n- 状态：${document.status === "draft" ? "草案" : "待确认"}`)
    + subsection("2. 输入与输出", `**输入**\n\n${list(document.inputs)}\n\n**输出**\n\n${list(document.outputs)}`)
    + subsection("3. 文档正文", document.sections.map((section) => [`### ${section.heading}`, "", value(section.content), "", "检查项：", list(section.checklist), "", `引用：${section.references.join("、")}`].join("\n")).join("\n"))
    + subsection("4. 完成与验收", list(document.acceptance));
}

function renderAdr(project: Project, item: Project["engineering"]["architectureDecisions"][number]) {
  return documentHeader(project, `${item.id} ${item.title}`, item.id, "架构决策记录（ADR）")
    + subsection("1. 决策状态", value(item.status))
    + subsection("2. 背景", value(item.context))
    + subsection("3. 决策", value(item.decision))
    + subsection("4. 备选方案", list(item.alternatives))
    + subsection("5. 影响", list(item.consequences))
    + subsection("6. 评审要求", list(["由产品、研发、测试和运维相关方评审。", "接受前检查与 API、数据、部署和测试文档是否一致。", "发生变更时新增版本或新的 ADR，不覆盖已批准历史。"]));
}

function renderApi(project: Project, api: Project["engineering"]["apiContracts"][number]) {
  return documentHeader(project, `${api.id} ${api.method} ${api.path}`, api.id, "API 接口契约")
    + subsection("1. 接口定义", `- 方法：${value(api.method)}\n- 路径：${value(api.path)}\n- 用途：${value(api.purpose)}\n- 认证与权限：${value(api.auth)}\n- 幂等策略：${value(api.idempotency)}\n- 超时策略：${value(api.timeout)}\n- 重试策略：${value(api.retryPolicy)}\n- 限流策略：${value(api.rateLimit)}\n- 副作用：${value(api.sideEffects)}`)
    + subsection("2. 请求契约", table(["字段", "类型", "必填", "描述", "示例"], api.request.fields.map((field) => [field.name, field.type, field.required ? "是" : "否", field.description, field.example])))
    + subsection("3. 响应契约", `成功状态：${value(api.response.successStatus)}\n\n${table(["字段", "类型", "必返", "描述", "示例"], api.response.fields.map((field) => [field.name, field.type, field.required ? "是" : "否", field.description, field.example]))}`)
    + subsection("4. 错误契约", table(["错误码", "发生条件", "响应"], api.errors.map((error) => [error.code, error.when, error.response])))
    + subsection("5. 请求与响应示例", `请求示例：\n\n\`\`\`json\n${api.requestExample}\n\`\`\`\n\n响应示例：\n\n\`\`\`json\n${api.responseExample}\n\`\`\``)
    + subsection("6. 验收要求", list(["请求和响应字段与数据模型一致。", "所有错误都能被前端显示或被任务系统记录。", "超时、重试、幂等、限流和副作用经过接口测试。", "示例可以通过 JSON Schema 或契约测试校验。"]));
}

function renderEntity(project: Project, entity: Project["engineering"]["dataEntities"][number]) {
  return documentHeader(project, `数据实体 ${entity.name}`, `ENTITY-${slug(entity.name, "entity")}`, "数据模型设计")
    + subsection("1. 实体定义", `- 用途：${value(entity.purpose)}\n- 主键：${value(entity.primaryKey)}\n- 索引：${entity.indexes.join("；") || NOT_PROVIDED}\n- 关系：${entity.relationships.join("；") || NOT_PROVIDED}\n- 留存与删除：${value(entity.retention)}`)
    + subsection("2. 字段", table(["字段", "类型", "必填", "描述", "来源"], entity.fields.map((field) => [field.name, field.type, field.required ? "是" : "否", field.description, field.source])))
    + subsection("3. 索引、关系与约束", `${labeledList("索引", entity.indexes)}\n\n${labeledList("关系", entity.relationships)}\n\n${labeledList("约束", entity.constraints)}`)
    + subsection("4. 生命周期", labeledList("状态与生命周期步骤", entity.lifecycle))
    + subsection("5. 数据边界", "只保存业务需要且获得授权的数据。生产数据、个人信息、留存期限和删除权必须由项目相关方确认；本文档不把建议写成已发生事实。")
    + subsection("6. 验收要求", list(["字段约束和 API 契约一致。", "索引、关系、约束和迁移策略已经评审。", "生命周期状态可以被服务端和审计日志观察。", "留存、脱敏、删除和备份规则已经确认。"]));
}

function renderState(project: Project, model: Project["engineering"]["stateModels"][number]) {
  return documentHeader(project, `${model.id} ${model.name}`, model.id, "状态机设计")
    + subsection("1. 状态定义", `- 初始状态：${value(model.initialState)}\n- 终止状态：${model.terminalStates.join("、")}\n\n${labeledList("全部状态", model.states)}`)
    + subsection("2. 状态转换", table(["从", "事件", "到", "条件", "副作用"], model.transitions.map((transition) => [transition.from, transition.event, transition.to, transition.guard, transition.sideEffect])))
    + subsection("3. 实现规则", list(["状态转换必须由服务端原子操作或事件处理驱动，前端不得自行伪造终态。", "重复事件必须有幂等规则，过期版本或非法转换必须返回可识别错误。", "异常状态必须能被观察、重试或人工接管，并记录状态变更前后值。", "任何新状态、新事件或新副作用都必须同步 API、测试和追踪矩阵。"]))
    + subsection("4. 验收要求", list(["所有状态都有进入条件和离开事件。", "初始状态和终止状态与持久化约束一致。", "异常状态可以被观察、重试或人工接管。", "前端展示状态必须来自服务端真实状态，不使用本地假定覆盖。"]));
}

function renderTest(project: Project, testCase: Project["engineering"]["testing"]["cases"][number]) {
  return documentHeader(project, `${testCase.id} ${testCase.title}`, testCase.id, "测试计划与需求追踪矩阵")
    + subsection("1. 测试定义", `- 类型：${value(testCase.type)}\n- 优先级：${value(testCase.priority)}\n- 自动化建议：${value(testCase.automation)}`)
    + subsection("2. 前置条件", list(testCase.preconditions))
    + subsection("3. 执行步骤", numberedList(testCase.steps))
    + subsection("4. 测试数据与预期", `${labeledList("测试数据", testCase.testData)}\n\n预期结果：${value(testCase.expected)}\n\n预期证据：${value(testCase.expectedEvidence)}\n\n清理方式：${value(testCase.cleanup)}`)
    + subsection("5. 测试判定", "只有实际执行结果满足预期，且相关接口、数据和页面没有产生未记录副作用时，测试才可标记通过。模型建议不能替代测试执行结果；执行人、执行时间、制品版本和证据地址需要在测试系统中补录。")
    + subsection("6. 失败处理", list(["失败时保留请求、响应、日志 request_id 和环境版本，禁止只记录‘不通过’。", "阻断级失败必须阻止发布，并创建可追踪缺陷或回归任务。", "修复后必须重新执行本用例以及受影响的关联用例。"]));
}

function renderTask(project: Project, task: Project["engineering"]["tasks"][number]) {
  return documentHeader(project, `${task.id} ${task.title}`, task.id, "实施任务与需求追踪矩阵")
    + subsection("1. 任务定义", `- 类型：${value(task.type)}\n- 优先级：${value(task.priority)}\n- 负责角色：${value(task.assigneeRole)}\n- 工作量：${value(task.estimate)}\n- 描述：${value(task.description)}\n- 依赖：${task.dependsOn.join("；") || "无"}\n- 交付物：${value(task.deliverable)}`)
    + subsection("2. 验收条件", list(task.acceptance))
    + subsection("3. 开始条件", "关联需求、接口、数据和测试的 ID 已存在；必要的架构决策已经评审；未知事项已经明确标记；依赖任务已经完成或提供可复现的测试替代物。")
    + subsection("4. 完成定义", list(task.definitionOfDone))
    + subsection("5. 完成条件", "交付物已提交，自动化或人工测试已执行，关联文档已经同步，且不存在未记录的假设或虚假完成状态。任务状态只能由项目任务系统或评审记录更新，模型生成的任务清单不代表任务已经完成。");
}

function renderTraceability(project: Project) {
  return documentHeader(project, "需求追踪矩阵", "TRACEABILITY", "需求、功能、页面、API、数据、测试和开发任务")
    + subsection("1. 追踪关系", table(["需求", "功能", "页面", "API", "实体", "测试", "任务", "状态", "备注"], project.engineering.traceability.map((trace) => [trace.requirementId, trace.featureId, trace.screenId, trace.apiId, trace.entityName, trace.testIds.join("、"), trace.taskId, trace.status === "covered" ? "已覆盖" : "待确认", trace.note])))
    + subsection("2. 校验规则", list(["每个需求必须能够定位到功能、测试和任务。", "引用的功能、页面、API、实体、测试和任务 ID 必须真实存在。", "缺少关联时标记待确认，不使用标题相似度自动填充。", "修改任一关联对象后重新执行追踪检查。"]));
}

function renderReadiness(project: Project) {
  const readiness = project.readiness;
  if (!readiness) {
    return documentHeader(project, "开发准入审查", "DEVELOPMENT-READINESS", "当前项目结构")
      + subsection("1. 审查状态", "尚未完成自动化开发准入审查，因此不能确认项目可以进入开发或导出交付包。")
      + subsection("2. 处理要求", list(["重新生成项目并等待服务端完成结构校验。", "所有阻断项修订后必须重新审查。", "自动检查不能替代人工安全、隐私、合规和验收评审。"]));
  }
  const status = readiness.status === "ready" ? "自动检查通过，待人工评审" : readiness.status === "blocked" ? "存在阻断项，不得开发" : "需要修订后重新审查";
  const stageRows = readiness.stages.map((item) => [
    item.id,
    item.label,
    String(item.score),
    item.status === "pass" ? "通过" : item.status === "warning" ? "警告" : "阻断",
    String(item.checks.filter((checkItem) => checkItem.status === "fail").length),
    String(item.checks.filter((checkItem) => checkItem.status === "warning").length),
  ]);
  const issueRows = readiness.issues.map((item) => [item.id, item.label, item.status === "warning" ? "警告" : "阻断", item.detail, item.evidence, item.remediation]);
  return documentHeader(project, "开发准入审查", "DEVELOPMENT-READINESS", "服务端自动化结构、一致性和交付检查")
    + subsection("1. 总体结论", `- 自动化评分：${readiness.score}/${readiness.threshold}\n- 状态：${status}\n- 审查轮次：${readiness.revisionCount}\n- 审查时间：${readiness.auditedAt}\n\n${readiness.summary}`)
    + subsection("2. 阶段评分", table(["阶段 ID", "阶段", "分数", "状态", "阻断数", "警告数"], stageRows))
    + subsection("3. 问题与修订建议", readiness.issues.length > 0
      ? table(["编号", "检查项", "级别", "判定", "证据", "修订建议"], issueRows)
      : "未发现自动化结构、ID、状态图、任务依赖、API 契约或测试追踪阻断项。")
    + subsection("4. 开发前人工责任", list([
      "自动检查通过只代表当前结构化项目包满足系统规则，不代表代码已经实现、接口已经联调或测试已经执行。",
      "产品、研发、测试、安全、隐私和运维负责人仍需确认待确认项、容量目标、权限边界、数据留存、成本和上线门槛。",
      "任何项目内容被修改后，必须重新运行审查；旧评分不能继续作为新内容的准入依据。",
    ]));
}

function renderIndex(project: Project, files: readonly MarkdownFile[]) {
  const stageFiles = files.filter((file) => file.path.startsWith("stages/")).sort((a, b) => a.path.localeCompare(b.path));
  const featureFiles = files.filter((file) => file.path.startsWith("features/")).sort((a, b) => a.path.localeCompare(b.path));
  const engineeringFiles = files.filter((file) => file.path.startsWith("engineering/")).sort((a, b) => a.path.localeCompare(b.path));
  return documentHeader(project, "FDE 项目 Markdown 工程文档包", "INDEX", "客户原始想法、模型结构化产物和文档关联")
    + subsection("1. 项目摘要", `- 项目：${value(project.title)}\n- 原始想法：${value(project.idea)}\n- 文档包状态：${statusLine(project)}\n- 文件总数：${files.length}`)
    + subsection("交付入口", "先阅读 [DELIVERY-OVERVIEW.md](DELIVERY-OVERVIEW.md)，再查看 review 评审记录和 contracts 可验证附件。")
    + subsection("2. 使用顺序", numberedList([
      "先阅读阶段 01，确认事实、假设、开放问题和范围外事项。",
      "依次评审阶段 02 至 07，确认产品、用户、流程、MVP、原型和技术结论。",
      "阅读阶段 08 和 engineering 目录下的工程文档，确认接口、数据、状态、测试和部署设计。",
      "按 features 目录逐个评审功能级文档，并检查需求追踪矩阵。",
      "全部待确认项形成正式评审记录后，才进入编码和发布流程。",
    ]))
    + subsection("3. 阶段文档", stageFiles.map((file) => `- [${file.path}](${file.path})`).join("\n"))
    + subsection("4. 功能文档（每个 MVP 功能一份）", featureFiles.map((file) => `- [${file.path}](${file.path})`).join("\n"))
    + subsection("5. 工程文档", engineeringFiles.map((file) => `- [${file.path}](${file.path})`).join("\n"))
    + subsection("6. 真实数据与一致性声明", "本包不包含外部业务系统的项目状态、负责人、日期、金额或上线结果。模型生成内容均标记为待确认；没有建立 ID 关联的内容不会被自动推断。导出文件是当前会话的模型产物，不代表代码已经实现或测试已经通过。")
    + "\n";
}

export function createMarkdownDocuments(project: Project, options: { purpose?: "formal" | "review" } = {}): MarkdownFile[] {
  const reviewPackage = options.purpose === "review";
  if (!reviewPackage && project.deliveryReview) {
    const blockers = [...projectDeliveryBlockers(project), ...createEngineeringArtifacts(project).issues.filter((issue) => issue.severity === "blocker").map((issue) => `${issue.path}：${issue.message}`)];
    if (blockers.length) throw new Error(`正式交付评审尚未完成：${blockers.join("；")}`);
  }
  const files: MarkdownFile[] = [];
  const paths = new Set<string>();
  const add = (path: string, content: string) => {
    const safePath = safeExportPath(path);
    if (paths.has(safePath)) throw new Error(`导出文件路径重复：${safePath}`);
    paths.add(safePath);
    files.push({ path: safePath, content: `${content.trim()}\n` });
  };
  const stageDefinitions: Array<[string, string]> = [
    ["01-需求拆解.md", renderDecomposition(project)],
    ["02-项目说明.md", renderBrief(project)],
    ["03-目标用户.md", renderUsers(project)],
    ["04-核心流程.md", renderFlow(project)],
    ["05-MVP功能.md", renderMvp(project)],
    ["06-可点击原型.md", renderPrototype(project)],
    ["07-技术可行性.md", renderTech(project)],
    ["08-工程文档.md", renderEngineering(project)],
  ];
  stageDefinitions.forEach(([name, content]) => add(`stages/${name}`, content));

  project.features.forEach((feature) => add(`features/${safePathSegment(feature.id, "feature")}-${slug(feature.title, "feature")}.md`, renderFeature(project, feature)));
  project.engineering.documents.forEach((document) => add(`engineering/${safePathSegment(document.id, "document")}-${slug(document.title, "document")}.md`, renderFormalEngineeringDocument(project, document)));
  project.engineering.architectureDecisions.forEach((item) => add(`engineering/adr/${safePathSegment(item.id, "adr")}-${slug(item.title, "adr")}.md`, renderAdr(project, item)));
  project.engineering.apiContracts.forEach((api) => add(`engineering/api/${safePathSegment(api.id, "api")}-${slug(`${api.method}-${api.path}`, "api")}.md`, renderApi(project, api)));
  project.engineering.dataEntities.forEach((entity) => add(`engineering/data/ENTITY-${slug(entity.name, "entity")}.md`, renderEntity(project, entity)));
  project.engineering.stateModels.forEach((model) => add(`engineering/state/${safePathSegment(model.id, "state")}-${slug(model.name, "state")}.md`, renderState(project, model)));
  project.engineering.testing.cases.forEach((testCase) => add(`engineering/tests/${safePathSegment(testCase.id, "test")}-${slug(testCase.title, "test")}.md`, renderTest(project, testCase)));
  project.engineering.tasks.forEach((task) => add(`engineering/tasks/${safePathSegment(task.id, "task")}-${slug(task.title, "task")}.md`, renderTask(project, task)));
  add("engineering/DEVELOPMENT-READINESS.md", renderReadiness(project));
  add("engineering/TRACEABILITY.md", renderTraceability(project));
  createDeliveryFiles(project).forEach((file) => add(file.path, file.content));
  add("README.md", renderIndex(project, [...files, { path: "README.md", content: "" }]));
  if (reviewPackage) {
    const pending = [...(project.readiness?.status !== "ready" ? ["整体开发准入审计尚未完成或未通过；请继续审计或由开发人员检查，不能作为正式交付基线。"] : []), ...projectDeliveryBlockers(project), ...createEngineeringArtifacts(project).issues.map((issue) => `${issue.path}：${issue.message}`)];
    const notice = "方案草稿 · 待技术评审。此包用于沟通和研发接手，不代表技术风险已验证、正式交付已确认或可以直接上线。";
    for (const file of files) if (file.path.endsWith(".md")) file.content = `> ${notice}\n\n${file.content}`;
    add("START-HERE.md", `# 先看这里：把方案交给开发人员\n\n${notice}\n\n你无需填写技术评审表即可下载和分享这份方案。先核对目标用户、核心功能及范围是否符合你的想法，再把整个包交给开发人员。\n\n请开发人员核对接口、数据、权限、验收和风险；有疑问时用业务语言向你确认。\n\n## 待技术评审事项\n\n${pending.length ? pending.map((item) => `- ${item}`).join("\n") : "- 当前未发现待处理项，仍须由开发人员验证实际实现和运行结果。"}`);
  }
  const manifest = files.find((file) => file.path === "MANIFEST.json");
  if (manifest) manifest.content = JSON.stringify({ ...JSON.parse(manifest.content), ...(reviewPackage ? { deliveryStatus: "draft_for_technical_review", formallyApproved: false, auditStatus: project.readiness?.status ?? "not_completed" } : {}), files: files.map((file) => file.path), fileCount: files.length }, null, 2) + "\n";
  return files;
}

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u16(valueToWrite: number) {
  return new Uint8Array([valueToWrite & 0xff, (valueToWrite >>> 8) & 0xff]);
}

function u32(valueToWrite: number) {
  return new Uint8Array([valueToWrite & 0xff, (valueToWrite >>> 8) & 0xff, (valueToWrite >>> 16) & 0xff, (valueToWrite >>> 24) & 0xff]);
}

function concatBytes(chunks: readonly Uint8Array[]) {
  const result = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  chunks.forEach((chunk) => { result.set(chunk, offset); offset += chunk.length; });
  return result;
}

export function createMarkdownZip(files: readonly MarkdownFile[]): Blob {
  if (files.length === 0 || files.length > 0xffff) throw new Error("导出文件数量超出 ZIP 格式限制。");
  const encoder = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const paths = new Set<string>();
  let totalBytes = 0;

  files.forEach((file) => {
    const safePath = safeExportPath(file.path);
    if (paths.has(safePath)) throw new Error(`导出文件路径重复：${safePath}`);
    paths.add(safePath);
    const name = encoder.encode(safePath);
    const data = encoder.encode(file.content);
    if (name.length > 0xffff) throw new Error("导出文件名过长。");
    totalBytes += data.length;
    if (totalBytes > 16 * 1024 * 1024) throw new Error("导出内容超过 16 MB 限制。");
    const checksum = crc32(data);
    const localHeader = concatBytes([u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(dosTime), u16(dosDate), u32(checksum), u32(data.length), u32(data.length), u16(name.length), u16(0), name]);
    localChunks.push(localHeader, data);
    const centralHeader = concatBytes([u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(dosTime), u16(dosDate), u32(checksum), u32(data.length), u32(data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name]);
    centralChunks.push(centralHeader);
    offset += localHeader.length + data.length;
  });

  const centralDirectory = concatBytes(centralChunks);
  const localDirectory = concatBytes(localChunks);
  const end = concatBytes([u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(centralDirectory.length), u32(localDirectory.length), u16(0)]);
  return new Blob([localDirectory, centralDirectory, end], { type: "application/zip" });
}
