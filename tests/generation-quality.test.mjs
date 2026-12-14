import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

const longText = (label) => `${label}。本设计说明输入来源、处理边界、输出结果、失败分支、权限约束、验证证据和待确认事项，研发可以据此拆分实现并在评审时逐项确认。`;

function productPayload() {
  const scenario = (id, title) => ({
    id,
    title,
    actorId: "ACT-001",
    actor: "客户产品负责人",
    trigger: "客户提交一段需要进一步拆解的软件想法并请求形成开发基线",
    precondition: "客户已经提供业务目标、主要参与角色和希望解决的实际问题",
    steps: ["记录客户原始输入并标记事实与假设", "拆解角色、场景、目标和边界", "输出可以由客户逐项确认的验收条件"],
    success: "客户可以看到需求来源、方案假设、验收条件和后续确认动作，并能决定是否进入工程设计阶段",
    exceptions: ["输入信息不足时列出具体缺口并暂停生成", "模型调用失败时保留原始输入并返回可诊断错误", "结构校验不通过时重试并禁止展示不完整报告"],
  });
  const feature = (id, title, index) => ({
    id,
    title,
    description: `${title}负责把客户想法中的第 ${index} 类目标转化为可审查的工程对象，明确触发、处理、输出和失败边界。`,
    value: `让客户能够在第 ${index} 个设计环节获得可验证的结果，并减少开发前的沟通遗漏和返工成本。`,
    priority: index === 1 ? "P0" : "P1",
    userStory: `作为客户产品负责人，我希望使用${title}查看可执行的设计细节，以便在开发开始前确认范围、风险和验收证据。`,
    requirementIds: [`AC-${String(((index - 1) % 5) + 1).padStart(3, "0")}`],
    scenarioIds: [`SCN-${String(((index - 1) % 3) + 1).padStart(3, "0")}`],
    preconditions: ["原始想法已经保存并完成基础格式校验"],
    acceptanceCriteria: ["页面展示对象的完整字段和来源", "失败时展示具体原因并不生成虚假内容", "用户可以据此确认或返回修改输入"],
    businessRules: ["所有结论必须区分客户事实、模型建议和待确认问题", "没有通过结构校验的对象不得进入正式工程文档"],
    edgeCases: ["输入为空或只有无法解释的短句时必须停在需求澄清", "模型超时、返回 Markdown 或缺少字段时必须保留失败状态"],
    dependencies: ["需求拆解结果和版本状态契约", "项目版本和模型调用状态数据"],
  });
  const screen = (id, label, title, featureIds) => ({
    id,
    label,
    title,
    description: `这是${title}，用于展示当前阶段的输入、处理进度、可观察输出、错误原因和下一步确认动作。`,
    cta: "确认并继续",
    route: `/projects/:projectId/${id}`,
    featureIds,
    layout: ["顶部项目状态和阶段导航", "主体内容、证据和下一步操作区域"],
    components: ["阶段进度组件", "结构化内容卡片", "错误和待确认事项面板"],
    states: ["初始空状态", "模型请求加载状态", "结构校验通过状态", "错误和人工接管状态"],
    interactions: ["点击阶段导航查看已经生成的内容", "点击确认按钮记录版本确认并进入下一阶段", "失败时点击返回输入或重新生成并保留错误详情"],
    dataBindings: ["绑定项目版本、阶段状态和 readiness 检查结果", "绑定模型调用日志、文档对象和真实引用 ID"],
    accessibility: ["所有控件具有可读标签、键盘焦点顺序和明确的禁用状态", "错误颜色同时提供文字说明，动态进度通过可访问区域播报"],
  });
  return {
    title: "AI 软件工程落地助手",
    idea: "客户希望输入一个软件想法后得到完整的开发前工程设计和可执行文档",
    oneLiner: "把未经整理的软件想法转化为可评审、可验证、可分工的开发基线。",
    brief: {
      problem: "客户通常只有目标和零散想法，缺少需求、原型、接口、数据、测试和交付之间的完整连接。",
      solution: "系统通过模型分阶段拆解，并对每个阶段执行结构、深度、引用和一致性审计。",
      goal: "形成可评审、可验证、可分工的软件开发前工程基线；真实模型可用且客户完成确认后再交付研发团队。",
      constraints: "系统不编造客户未提供的事实；模型失败、配置缺失或校验不通过时只返回失败状态。",
    },
    decomposition: {
      facts: ["客户需要从想法进入软件开发前设计", "结果需要覆盖产品、原型、技术和工程文档"],
      goal: "形成可评审、可验证、可分工的软件开发前工程基线",
      actors: [
        { id: "ACT-001", name: "客户产品负责人", role: "提供目标和确认边界", needs: "需要快速审查从想法到实施计划的完整链路", evidence: "来自本次客户输入和待确认的业务资料" },
        { id: "ACT-002", name: "研发团队", role: "根据工程文档实现系统", needs: "需要接口、数据、状态、测试和任务的可执行约束", evidence: "来自软件开发前的交付要求" },
      ],
      scenarios: [scenario("SCN-001", "正常生成开发基线"), scenario("SCN-002", "模型返回内容需要修订"), scenario("SCN-003", "模型不可用时人工接管")],
      inputs: ["客户原始想法和当前项目版本", "用户明确提供的模型连接配置和确认信息"],
      outputs: ["需求拆解、产品说明、用户、流程、MVP 和可点击原型", "接口、数据、测试、部署、任务和追踪文档"],
      assumptions: ["客户会对待确认问题逐项补充或确认", "所选模型能够返回合法 JSON 且满足上下文长度要求"],
      constraints: ["不允许用演示数据填充真实项目报告", "密钥只在当前浏览器会话和服务端请求中使用"],
      openQuestions: ["正式部署时的身份认证、租户隔离和数据留存策略待客户确认"],
      acceptanceCriteria: [
        { id: "AC-001", criterion: "输入想法可以生成带来源和边界的需求拆解", verification: "检查需求对象、场景、事实和待确认问题均可追溯" },
        { id: "AC-002", criterion: "MVP 功能和流程可以映射到页面、接口、数据和测试", verification: "检查追踪矩阵覆盖每个功能、页面和验收标准" },
        { id: "AC-003", criterion: "工程文档每章包含输入、处理、输出、异常、边界和证据", verification: "执行文档深度和引用 ID 审计" },
        { id: "AC-004", criterion: "模型失败或返回不合格结构时不展示虚假项目包", verification: "模拟超时、非法 JSON 和缺字段响应" },
        { id: "AC-005", criterion: "合格项目可以导出 Markdown 工程文档包", verification: "检查阶段文档、功能文档、正式工程文档和追踪矩阵均有内容" },
      ],
      outOfScope: ["本阶段不自动写入客户生产代码或部署生产环境", "本阶段不推断未提供的客户经营数据和外部事实"],
    },
    users: [
      { actorId: "ACT-001", name: "客户产品负责人", role: "Primary user", description: "负责提出软件想法、确认业务目标、审查生成内容并决定是否进入研发排期。", tags: ["需求", "确认"], jobs: ["提交并持续补充完整的软件想法", "确认项目范围、风险和验收证据"], painPoints: ["不知道开发前需要准备哪些工程文档", "不同岗位之间的信息容易丢失或重复"], successSignals: ["可以定位每个结论的来源和状态", "研发拿到文档后能直接拆分任务"], evidence: "主要用户来自本次客户对从想法到落地结果的明确要求。", primary: true },
      { actorId: "ACT-002", name: "研发团队", role: "Secondary user", description: "接收已确认的工程基线，评审接口、数据、状态、测试和任务依赖后进行实现。", tags: ["研发", "测试"], jobs: ["评审工程约束、接口和实现边界", "执行测试、部署和交付任务"], painPoints: ["需求描述过于简单导致反复澄清", "接口和验收证据没有统一来源"], successSignals: ["每项核心任务都有完成定义", "关键流程可以用测试证据验收"], evidence: "协作用户由客户要求的完整软件工程文档范围推导，具体团队成员待确认。" },
    ],
    flow: [1, 2, 3, 4, 5].map((index) => ({
      title: ["提交想法", "需求拆解", "工程设计", "质量审计", "确认与交付"][index - 1],
      description: "系统在该步骤记录真实输入和模型响应，执行对应结构校验，保存版本、证据和失败原因，并决定是否允许进入下一阶段。",
      actorId: index === 1 ? "ACT-001" : "ACT-002",
      actor: index === 1 ? "客户产品负责人" : "研发团队",
      scenarioId: `SCN-${String(((index - 1) % 3) + 1).padStart(3, "0")}`,
      preconditions: ["项目版本存在且当前阶段允许执行"],
      inputs: ["客户原始想法和上一阶段结构化结果"],
      systemActions: ["调用服务端模型适配器并记录 request_id", "解析 JSON、检查字段、数量、引用和跨对象一致性"],
      outputs: ["阶段结果、状态、检查项和下一步动作"],
      exceptions: ["模型超时或鉴权失败时返回明确错误并保留原输入", "结构或引用不合格时触发针对性修订，耗尽次数后停止生成"],
      screenId: ["overview", "input", "engineering"][Math.min(index - 1, 2)],
    })),
    features: ["需求拆解", "产品定义", "工程文档", "质量门禁", "Markdown 交付"].map((title, index) => feature(`FEAT-${String(index + 1).padStart(3, "0")}`, title, index + 1)),
    prototype: [screen("overview", "项目总览", "项目总览", ["FEAT-001", "FEAT-003", "FEAT-004"]), screen("input", "需求输入", "需求输入与模型配置", ["FEAT-001", "FEAT-002"]), screen("engineering", "工程交付", "工程文档和追踪矩阵", ["FEAT-002", "FEAT-003", "FEAT-005"])],
    tech: {
      conclusion: "在真实模型接口可用、客户确认身份与数据边界、并接受分阶段生成延迟的前提下，本项目技术上有条件可行；生产上线前仍需验证租户隔离、成本和模型稳定性。",
      score: 86,
      summary: "核心风险集中在结构化长文本生成、跨阶段引用一致性、模型限流和失败恢复，系统应以服务端适配、严格 schema、审计门禁和人工确认作为第一版基础。",
      stack: ["React 与 TypeScript 负责阶段工作台", "服务端模型适配器负责密钥和供应商协议", "Markdown 导出器负责可审查工程包"],
      risks: ["长上下文模型响应截断会导致文档不完整，需通过 token 预算和重试验证", "模型输出内容可能过于抽象，需通过字段深度和准入审计阻断", "供应商限流或网络波动会影响生成时延，需定义队列和恢复策略"],
      architecture: [1, 2, 3, 4].map((index) => ({ title: `架构层 ${index}`, description: "该层定义输入、输出、依赖、错误边界和可测试接口，并通过稳定对象 ID 与其他层建立追踪关系。", ...(index === 1 ? { primary: true } : {}) })),
      assumptions: ["客户可以提供可用的模型接口地址和授权方式", "项目数据可以在当前部署环境中安全保存并按版本管理", "模型供应商支持足够的上下文和结构化 JSON 输出"],
      verificationPlan: ["使用真实模型测试完整长文档生成并记录 token、耗时和失败率", "用故障注入验证超时、非法 JSON、限流和重试后的状态", "用代表性需求集检查引用 ID、流程映射和任务依赖无断链", "在 staging 环境由产品、研发、测试共同完成验收"],
      operationalNotes: ["API Key 不进入浏览器持久化和导出文档，日志只保留脱敏 request_id", "模型、Prompt 和结构版本需要可追踪，变更时必须重新执行质量门禁", "正式环境需要配置成本、延迟、错误率和队列积压监控"],
    },
    docs: ["产品需求基线", "用户与场景", "流程规格", "原型规格", "技术可行性", "交付说明"].map((title) => ({ title, description: longText(`${title}用于说明项目范围和评审边界`), type: "PRODUCT" })),
  };
}

function engineeringDocumentsPayload() {
  const refs = ["AC-001", "FEAT-001", "overview", "API-001", "Project", "TEST-001", "TASK-001", "ADR-001"];
  const sections = (id) => Array.from({ length: 5 }, (_, index) => ({
    heading: `${id} 第 ${index + 1} 节实施规则`,
    content: longText(`${id} 第 ${index + 1} 节说明适用范围、输入字段、处理顺序、输出对象、异常分支、权限边界、版本策略和验证证据`),
    checklist: ["输入来源已确认", "处理和异常可执行", "输出证据可以留存"],
    references: [refs[index % refs.length]],
  }));
  return {
    engineering: {
      documents: Array.from({ length: 12 }, (_, index) => ({
        id: `DOC-${String(index + 1).padStart(3, "0")}`,
        title: `正式工程文档 ${index + 1}`,
        type: ["PRD", "USE-CASE", "FLOW", "PROTOTYPE", "ARCH", "MODULE", "API", "DATA", "AI", "TEST", "OPS", "PLAN"][index],
        version: "0.1.0",
        audience: "产品、设计、前端、后端、测试、运维和项目负责人",
        purpose: longText(`文档 ${index + 1} 的用途`),
        inputs: ["需求拆解结果和客户确认记录"],
        outputs: ["可以进入评审和任务拆分的工程基线"],
        sections: sections(`DOC-${String(index + 1).padStart(3, "0")}`),
        acceptance: ["结构字段和章节完整并且可以通过自动化校验", "实现边界、异常处理和失败恢复规则明确", "引用对象均来自当前项目且没有断链", "相关岗位可以依据本文档执行评审和任务拆分"],
        status: "to_confirm",
      })),
      directory: ["app/ 页面路由", "components/ UI 组件", "domain/ 领域用例", "server/ 服务编排", "api/ 接口适配", "db/ 数据访问", "ai/ 模型适配", "tests/ 自动化测试"],
      architectureDecisions: [1, 2, 3].map((index) => ({
        id: `ADR-${String(index).padStart(3, "0")}`,
        title: `架构决策 ${index}`,
        status: "to_confirm",
        context: longText(`决策 ${index} 的背景`),
        decision: longText(`决策 ${index} 的方案`),
        alternatives: ["单体实现方案需要在评审时比较"],
        consequences: ["边界更清楚但需要维护稳定契约", "可以替换模型和基础设施实现"],
      })),
    },
  };
}

function engineeringSystemPayload() {
  const makeModule = (id, name) => ({
    id,
    name,
    responsibility: `${name}负责业务编排、权限校验和结果输出`,
    interfaces: ["提供稳定的模块调用接口", "暴露可观测的失败结果"],
    dependencies: ["项目版本仓储", "服务端模型适配器"],
    failureHandling: "失败时保留输入、记录错误并允许重试",
    dataFlow: ["接收上游结构化对象并校验版本", "输出下游可追踪对象和错误证据"],
    testStrategy: "使用接口测试验证输入、状态和输出",
  });
  const apiField = (name, type = "structured-string-type") => ({ name, type, required: true, description: `${name}字段`, example: type === "number" ? "202" : "example-value-for-test" });
  const api = (id, path) => ({
    id,
    method: "POST",
    path,
    purpose: `${id}查询项目生成状态`,
    auth: "按租户权限校验",
    request: { contentType: "application/json", fields: [apiField("projectId"), apiField("requestId"), apiField("payloadData")] },
    response: { successStatus: "202 Accepted", contentType: "application/json", fields: [apiField("statusCode", "number"), apiField("resultData"), apiField("readinessData")] },
    errors: [
      { code: "ERR_INVALID_REQUEST", when: "当请求字段缺失、类型错误或格式不符合契约时触发", response: "返回字段错误详情" },
      { code: "ERR_MODEL_TIMEOUT", when: "当模型请求超时或下游服务暂时不可用时触发", response: "返回可重试状态" },
      { code: "ERR_CONFLICT_STATE", when: "当项目状态冲突或请求重复提交时触发", response: "返回当前状态" },
    ],
    idempotency: "请求键去重避免重复操作",
    timeout: "120秒超时",
    retryPolicy: "网络失败重试",
    rateLimit: "按租户限流",
    requestExample: { projectId: "prj_demo", requestId: "req_demo", payloadData: "example-payload" },
    responseExample: { statusCode: 202, resultData: "accepted", readinessData: "pending" },
    sideEffects: "写入版本并记录审计",
  });
  const entity = (name) => ({
    name,
    purpose: `保存${name}的输入、状态和版本引用`,
    primaryKey: "id",
    fields: ["id", "projectVersion", "statusValue", "createdAt"].map((field) => ({ name: `${field}AttributeField`, type: "text-or-timestamp-type", required: true, description: `${field}字段`, source: "来自客户输入" })),
    indexes: ["project-version-index", "status-created-index"],
    relationships: ["关联 Project 主实体和阶段状态记录"],
    constraints: ["同一项目版本的幂等键必须唯一", "删除前必须检查审计和追踪引用"],
    lifecycle: ["创建草稿", "提交后生成版本", "失败保留输入", "删除前执行审计"],
    retention: longText(`${name}的留存、导出和删除规则需由客户确认`),
  });
  return {
    engineering: {
      frontend: ["FE-001", "FE-002", "FE-003", "FE-004"].map((id, index) => makeModule(id, `前端模块 ${index + 1}`)),
      backend: ["BE-001", "BE-002", "BE-003", "BE-004"].map((id, index) => makeModule(id, `后端模块 ${index + 1}`)),
      apiContracts: [api("API-001", "/api/projects"), api("API-002", "/api/projects/:id/generate"), api("API-003", "/api/projects/:id/readiness")],
      dataEntities: [entity("Project"), entity("ProjectVersion"), entity("Document")],
      stateModels: [{
        id: "STATE-001",
        name: "项目生成状态",
        initialState: "draft",
        states: ["draft", "queued", "running", "waiting_confirmation", "succeeded", "failed"],
        terminalStates: ["succeeded", "failed"],
        transitions: [
          { from: "draft", event: "submit", to: "queued", guard: "输入经过基础校验且幂等键有效", sideEffect: "创建版本并写入排队事件" },
          { from: "queued", event: "worker_started", to: "running", guard: "唯一消费者成功领取任务", sideEffect: "记录开始时间和模型配置摘要" },
          { from: "running", event: "quality_passed", to: "waiting_confirmation", guard: "所有阶段通过结构和一致性审计", sideEffect: "保存正式报告和 readiness 结果" },
          { from: "running", event: "model_failed", to: "failed", guard: "模型错误或修订次数耗尽", sideEffect: "保存脱敏错误并允许人工接管" },
        ],
      }],
      nonFunctionalRequirements: ["性能", "可靠性", "安全性", "可维护性", "可观测性"].map((category, index) => ({ id: `NFR-${String(index + 1).padStart(3, "0")}`, category, requirement: longText(`${category}目标`), target: "在项目方确认的 staging 基线内达标", verification: "通过自动化测试、监控指标和验收记录验证" })),
    },
  };
}

function engineeringQualityPayload() {
  const testCase = (index) => ({
    id: `TEST-${String(index).padStart(3, "0")}`,
    title: `测试场景 ${index}`,
    type: "接口测试",
    priority: index === 1 ? "P0" : "P1",
    preconditions: ["staging 已部署待测版本且数据库迁移成功", "测试租户、模型替身和唯一幂等键已经准备"],
    steps: ["准备符合接口契约的请求并记录 request_id", "提交请求并校验 HTTP 状态、响应字段和审计记录", "查询项目状态直到成功、等待确认或失败终态并保存时间线"],
    expected: longText(`测试场景 ${index}的预期结果`),
    expectedEvidence: longText(`测试场景 ${index}需要留存的响应、日志、状态变化和截图证据`),
    testData: ["合法项目想法和结构化配置", "隔离的测试租户、模型响应和唯一幂等键"],
    cleanup: "删除或标记测试项目、清理队列消息并确认测试数据不会进入生产备份",
    automation: "使用 Node API 契约测试和 JSON Schema 断言自动执行，失败时上传脱敏证据",
  });
  return {
    engineering: {
      aiPlan: ["模型任务和 JSON schema 版本", "知识来源、引用和事实边界", "人工确认和敏感数据控制", "结构校验、重试、超时和降级", "Golden Set、离线评估和线上监控"],
      security: ["身份认证", "项目授权", "API Key 管理", "输入和输出脱敏", "审计日志", "模型提示注入防护"].map((area, index) => ({ id: `SEC-${String(index + 1).padStart(3, "0")}`, area, control: longText(`${area}控制`), verification: "通过安全测试、日志审查和配置检查验证" })),
      testing: {
        strategy: "采用单元、接口契约、集成、端到端和人工验收的分层测试，所有 P0 阻断问题、结构校验错误和追踪断链在发布前必须关闭。",
        levels: ["单元测试", "接口与契约测试", "集成测试", "端到端验收测试"],
        entryCriteria: ["需求和 API 契约已经评审", "测试环境和隔离数据已经准备", "模型替身和故障场景已经注册", "阻断风险已有处理方案"],
        exitCriteria: ["P0/P1 缺陷为零", "关键路径通过端到端测试", "AI 评估达到项目方确认门槛", "证据、报告和追踪矩阵已经归档"],
        cases: Array.from({ length: 10 }, (_, index) => testCase(index + 1)),
        evaluation: ["Golden Set 结构完整率", "事实边界和引用正确率", "异常路径覆盖率", "人工抽检失败样本", "发布前回归门槛"],
      },
    },
  };
}

function engineeringOperationsPayload() {
  const task = (index) => ({
    id: `TASK-${String(index).padStart(3, "0")}`,
    title: `交付任务 ${index}`,
    type: ["frontend", "backend", "data", "ai", "test", "security", "deployment", "docs", "backend", "test"][index - 1],
    priority: index <= 3 ? "P0" : "P1",
    assigneeRole: "对应研发或交付角色待确认",
    estimate: "工作量需要团队评审后确认",
    description: longText(`任务 ${index}的改动边界、依赖和验证动作`),
    dependsOn: index === 1 ? [] : [`TASK-${String(index - 1).padStart(3, "0")}`],
    deliverable: longText(`任务 ${index}的代码、配置、测试或工程文档交付物`),
    acceptance: ["实现边界和输入输出符合关联契约", "相关自动化测试执行并保存证据", "文档、回滚方式和追踪关系同步更新"],
    definitionOfDone: ["代码、配置或文档变更已经通过静态检查", "关联测试已执行且失败证据已经处理", "交付物路径、回滚方式和需求关系已经评审"],
  });
  const rows = [
    ["AC-001", "FEAT-001", "overview", "API-001", "Project", "TEST-001", "TASK-001"],
    ["AC-002", "FEAT-002", "input", "API-002", "ProjectVersion", "TEST-002", "TASK-002"],
    ["AC-003", "FEAT-003", "engineering", "API-003", "Document", "TEST-003", "TASK-003"],
    ["AC-004", "FEAT-004", "overview", "API-001", "Project", "TEST-004", "TASK-004"],
    ["AC-005", "FEAT-005", "engineering", "API-002", "ProjectVersion", "TEST-005", "TASK-005"],
    ["AC-001", "FEAT-001", "input", "API-003", "Document", "TEST-006", "TASK-006"],
    ["AC-002", "FEAT-002", "engineering", "API-001", "Project", "TEST-007", "TASK-007"],
    ["AC-003", "FEAT-003", "overview", "API-002", "ProjectVersion", "TEST-008", "TASK-008"],
    ["AC-004", "FEAT-004", "overview", "API-003", "Project", "TEST-009", "TASK-009"],
    ["AC-005", "FEAT-005", "engineering", "API-002", "ProjectVersion", "TEST-010", "TASK-010"],
  ];
  return {
    engineering: {
      deployment: {
        environments: ["development", "staging", "production"].map((name) => ({ name, purpose: longText(`${name}环境用途`), config: ["环境变量和版本配置"], dependencies: ["隔离的数据库和模型服务"], dataPolicy: "仅使用经过授权、脱敏或合成的数据" })),
        configuration: ["环境变量和密钥托管", "模型与 Prompt 版本", "数据库迁移向后兼容策略", "配置启动时进行完整校验"],
        pipeline: ["lint、单元和契约测试", "构建并发布版本化制品", "staging 冒烟测试", "生产审批和回滚点"],
        observability: ["结构化日志和 request_id", "模型延迟和错误率指标", "队列积压和失败告警", "健康检查和敏感信息脱敏"],
        rollback: ["保留上一稳定制品", "数据库迁移保持向后兼容", "模型和 Prompt 可以切换"],
        backupAndRecovery: ["定义备份频率、保留期、加密位置和失败告警", "定期演练恢复并记录 RPO、RTO、完整性和结论"],
        incidentResponse: ["定义告警分级和升级路径", "故障期间冻结高风险发布", "事后形成时间线、根因和改进任务"],
      },
      tasks: Array.from({ length: 10 }, (_, index) => task(index + 1)),
      traceability: rows.map(([requirementId, featureId, screenId, apiId, entityName, testId, taskId]) => ({ requirementId, featureId, screenId, apiId, entityName, testIds: [testId], taskId, status: "to_confirm", note: longText(`${requirementId} 到功能、页面、接口、数据、测试和任务的追踪说明`) })),
    },
  };
}

function payloadForPrompt(prompt) {
  if (prompt.includes("正式工程文档注册表")) return engineeringDocumentsPayload();
  if (prompt.includes("前端模块、后端模块")) return engineeringSystemPayload();
  if (prompt.includes("AI 应用方案")) return engineeringQualityPayload();
  if (prompt.includes("部署运维、开发任务")) return engineeringOperationsPayload();
  return productPayload();
}

test("generates a detailed development-ready package from a real HTTP model response", async () => {
  let requestCount = 0;
  let productAttempts = 0;
  let experienceAttempts = 0;
  let techAttempts = 0;
  let techRepairAttempts = 0;
  const server = createServer(async (request, response) => {
    requestCount += 1;
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = body.messages?.[0]?.content ?? body.input ?? "";
    const isProductStage = prompt.includes("你是资深 FDE 需求分析师");
    const isExperienceStage = prompt.includes("你是资深 FDE 产品设计师。只基于已经完成的需求拆解");
    const isTechStage = prompt.includes("你是资深 FDE 和系统架构师，负责为已经完成需求和产品设计的项目生成技术可行性结论");
    const firstProductPayload = productPayload();
    const incompleteTechPayload = { tech: { ...firstProductPayload.tech, risks: [] } };
    const isTechRepair = prompt.includes("当前技术结果：") && prompt.includes('"changes"');
    let content;
    if (isTechRepair) {
      techRepairAttempts += 1;
      content = JSON.stringify({ changes: { tech: { risks: firstProductPayload.tech.risks } } });
    } else if (isTechStage && techAttempts++ === 0) {
      content = JSON.stringify(incompleteTechPayload);
    } else if (isTechStage) {
      content = JSON.stringify({ tech: firstProductPayload.tech });
    } else if (isExperienceStage) {
      experienceAttempts += 1;
      content = JSON.stringify({ flow: firstProductPayload.flow, features: firstProductPayload.features, prototype: firstProductPayload.prototype, docs: firstProductPayload.docs });
    } else if (isProductStage) {
      productAttempts += 1;
      content = JSON.stringify(firstProductPayload);
    } else {
      content = JSON.stringify(payloadForPrompt(prompt));
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("generation-quality", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const response = await worker.fetch(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          idea: "客户希望输入软件想法后自动得到完整开发前工程文档",
          model: "mock-development-model",
          provider: "OpenAI 兼容接口",
          baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
          apiKey: "",
        }),
      }),
      { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
      { waitUntil() {}, passThroughOnException() {} },
    );

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.mode, "model", JSON.stringify({ payload, requestCount }));
    assert.equal(payload.model, "mock-development-model");
    assert.equal(payload.project.readiness.status, "ready");
    assert.ok(payload.project.readiness.score >= payload.project.readiness.threshold);
    assert.ok(payload.project.readiness.issues.every((issue) => issue.status === "warning"));
    assert.equal(payload.project.engineering.documents.length, 12);
    assert.ok(payload.project.engineering.documents.every((document) => document.sections.length >= 5 && document.sections.every((section) => section.content.length >= 80 && section.references.length > 0)));
    assert.ok(payload.project.features.every((feature) => feature.acceptanceCriteria.length >= 3 && feature.businessRules.length >= 2 && feature.edgeCases.length >= 2 && feature.dependencies.length >= 1));
    assert.ok(payload.project.engineering.testing.cases.every((testCase) => testCase.steps.length >= 3 && testCase.expectedEvidence && testCase.testData.length >= 2 && testCase.cleanup));
    assert.ok(payload.project.engineering.tasks.every((task) => task.acceptance.length >= 3 && task.definitionOfDone.length >= 3));
    assert.equal(productAttempts, 1);
    assert.equal(experienceAttempts, 1);
    assert.equal(techAttempts, 1);
    assert.equal(techRepairAttempts, 1);
    assert.equal(requestCount, 8);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("rejects an invalid technical repair without overwriting the validated product result", async () => {
  let techRepairRequests = 0;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = body.messages?.[0]?.content ?? body.input ?? "";
    const product = productPayload();
    const isTechStage = prompt.includes("你是资深 FDE 和系统架构师，负责为已经完成需求和产品设计的项目生成技术可行性结论");
    const isTechRepair = prompt.includes("当前技术结果：") && prompt.includes('"changes"');
    const content = isTechRepair
      ? (techRepairRequests += 1, JSON.stringify({ tech: product.tech }))
      : isTechStage
        ? JSON.stringify({ tech: { ...product.tech, risks: [] } })
        : JSON.stringify(product);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("invalid-tech-repair", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const response = await worker.fetch(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          idea: "客户希望输入软件想法后自动得到完整开发前工程文档",
          model: "mock-development-model",
          provider: "OpenAI 兼容接口",
          baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
          apiKey: "",
        }),
      }),
      { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
      { waitUntil() {}, passThroughOnException() {} },
    );

    const payload = await response.json();
    assert.equal(payload.mode, "fallback");
    assert.match(payload.error, /技术可行性阶段失败/);
    assert.match(payload.error, /修复响应必须返回 changes\.tech 对象/);
    assert.equal(techRepairRequests, 1);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("staged pipeline reports exact paths, repairs only the failed batch, and preserves its checkpoint", async () => {
  const product = productPayload();
  const validFoundation = {
    title: product.title,
    oneLiner: product.oneLiner,
    brief: product.brief,
    decomposition: {
      facts: product.decomposition.facts,
      goal: product.decomposition.goal,
      inputs: product.decomposition.inputs,
      outputs: product.decomposition.outputs,
      assumptions: product.decomposition.assumptions,
      constraints: product.decomposition.constraints,
      openQuestions: product.decomposition.openQuestions,
      outOfScope: product.decomposition.outOfScope,
    },
  };
  const prompts = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = body.messages?.[0]?.content ?? body.input ?? "";
    prompts.push(prompt);
    let content;
    if (prompt.includes("只根据需求骨架生成角色和用户画像")) {
      content = JSON.stringify({ actors: product.decomposition.actors, users: product.users.map((user, index) => ({ ...user, name: index === 0 ? "研发团队" : "客户产品负责人" })) });
    } else if (prompt.includes("局部修复请求")) {
      content = JSON.stringify(validFoundation);
    } else {
      content = JSON.stringify({
        ...validFoundation,
        oneLiner: "太短",
        brief: { ...validFoundation.brief, problem: "保留这条已经通过校验的原始业务问题，修复时不得被模型改写" },
        decomposition: { ...validFoundation.decomposition, openQuestions: ["待确认"] },
      });
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("staged-checkpoint", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const config = {
      idea: "客户希望输入软件想法后自动得到完整开发前工程文档",
      model: "mock-development-model",
      provider: "OpenAI 兼容接口",
      baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
      apiKey: "",
    };
    const foundationResponse = await worker.fetch(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...config, stage: "foundation", checkpoint: {} }),
      }),
      { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
      { waitUntil() {}, passThroughOnException() {} },
    );
    const foundationPayload = await foundationResponse.json();
    assert.equal(foundationPayload.mode, "partial", JSON.stringify(foundationPayload));
    assert.equal(foundationPayload.stage, "foundation");
    assert.equal(foundationPayload.completedStageCount, 1);
    assert.equal(foundationPayload.checkpoint.oneLiner, validFoundation.oneLiner);
    assert.equal(foundationPayload.checkpoint.brief.problem, "保留这条已经通过校验的原始业务问题，修复时不得被模型改写");
    assert.match(prompts[1], /oneLiner.*至少 12 个字符/);
    assert.match(prompts[1], /decomposition\.openQuestions\[0\].*至少 8 个字符/);

    const peopleResponse = await worker.fetch(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...config, stage: "people", checkpoint: foundationPayload.checkpoint }),
      }),
      { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
      { waitUntil() {}, passThroughOnException() {} },
    );
    const peoplePayload = await peopleResponse.json();
    assert.equal(peoplePayload.mode, "partial", JSON.stringify(peoplePayload));
    assert.equal(peoplePayload.completedStageCount, 2);
    assert.equal(peoplePayload.checkpoint.title, product.title);
    assert.equal(peoplePayload.checkpoint.users.length, 2);
    assert.equal(peoplePayload.checkpoint.decomposition.actors.length, 2);
    assert.equal(peoplePayload.checkpoint.users[0].name, "客户产品负责人");
    assert.equal(peoplePayload.checkpoint.users[1].name, "研发团队");
    assert.equal(prompts.length, 3);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("staged prototype batch repairs dangling screen and feature references before saving", async () => {
  const product = productPayload();
  const brokenPrototype = product.prototype.map((screen, index) => ({
    ...screen,
    id: ["detail_report", "finance_reports", "summary"][index],
    featureIds: index === 0 ? ["FEAT-001"] : ["FEAT-003"],
    ...(index === 1 ? { accessibility: ["支持键盘", "颜色提示"] } : {}),
    ...(index === 2 ? { dataBindings: ["绑定数据", "错误提示"] } : {}),
  }));
  const repairedPrototype = product.prototype.map((screen, index) => index === 2
    ? {
      ...screen,
      layout: ["主", "辅"],
      components: ["按钮", "表格"],
      states: ["空", "加载", "成功"],
      interactions: ["点击操作", "切换页面", "失败重试"],
      dataBindings: ["绑定数据", "错误提示"],
      accessibility: ["键盘", "颜色"],
    }
    : screen);
  const prompts = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = body.messages?.[0]?.content ?? body.input ?? "";
    prompts.push(prompt);
    const content = prompt.includes("原型引用修复请求")
      ? JSON.stringify({ prototype: repairedPrototype, docs: product.docs })
      : JSON.stringify({ prototype: brokenPrototype, docs: product.docs });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("staged-prototype-references", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const response = await worker.fetch(new Request("http://localhost/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idea: "客户希望输入软件想法后自动得到完整开发前工程文档",
        model: "mock-development-model",
        provider: "OpenAI 兼容接口",
        baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
        apiKey: "",
        stage: "prototype",
        checkpoint: product,
      }),
    }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });
    const payload = await response.json();
    assert.equal(payload.mode, "partial", JSON.stringify(payload));
    assert.equal(payload.checkpoint.prototype.length, product.prototype.length);
    assert.ok(payload.checkpoint.prototype[2].layout.every((item) => item.length >= 3));
    assert.ok(payload.checkpoint.prototype[2].dataBindings[0].length >= 8);
    assert.ok(payload.checkpoint.prototype[2].components.every((item) => item.length >= 3));
    assert.ok(payload.checkpoint.prototype[2].components.length >= 3);
    assert.ok(payload.checkpoint.prototype[2].states.length >= 4);
    assert.ok(payload.checkpoint.prototype[2].states.every((item) => item.length >= 3));
    assert.ok(payload.checkpoint.prototype[2].interactions.every((item) => item.length >= 8));
    assert.ok(payload.checkpoint.prototype.every((screen) => screen.dataBindings.every((binding) => binding.length >= 8)));
    assert.ok(payload.checkpoint.prototype.every((screen) => screen.accessibility.every((item) => item.length >= 8)));
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /原型引用修复请求/);
    assert.match(prompts[1], /可验证的键盘导航/);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("staged pipeline returns leaf-field diagnostics after bounded retries", async () => {
  const server = createServer(async (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: "项目", oneLiner: "短" }) } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("staged-diagnostics", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const response = await worker.fetch(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          idea: "客户希望输入软件想法后自动得到完整开发前工程文档",
          model: "mock-development-model",
          provider: "OpenAI 兼容接口",
          baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
          apiKey: "",
          stage: "foundation",
          checkpoint: {},
        }),
      }),
      { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
      { waitUntil() {}, passThroughOnException() {} },
    );
    const payload = await response.json();
    assert.equal(payload.mode, "error");
    assert.equal(payload.failureKind, "quality_error");
    assert.equal(payload.retryable, true);
    assert.equal(payload.stage, "foundation");
    assert.ok(payload.issues.some((item) => item.path === "oneLiner" && item.code === "min_length"));
    assert.ok(payload.issues.some((item) => item.path === "brief" && item.code === "type"));
    assert.match(payload.error, /经过 3 次生成\/定点修复后仍未通过/);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("staged pipeline distinguishes parse, schema, and connection failures", async () => {
  const product = productPayload();
  const validFoundation = {
    title: product.title,
    oneLiner: product.oneLiner,
    brief: product.brief,
    decomposition: {
      facts: product.decomposition.facts,
      goal: product.decomposition.goal,
      inputs: product.decomposition.inputs,
      outputs: product.decomposition.outputs,
      assumptions: product.decomposition.assumptions,
      constraints: product.decomposition.constraints,
      openQuestions: product.decomposition.openQuestions,
      outOfScope: product.decomposition.outOfScope,
    },
  };
  const startServer = async (handler) => {
    const server = createServer(handler);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    return { server, port: address.port };
  };
  const parseServer = await startServer(async (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: "not-json" } }] }));
  });
  const schemaServer = await startServer(async (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ ...validFoundation, title: 42 }) } }] }));
  });
  const connectionServer = await startServer(async (_request, response) => {
    response.writeHead(503, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "temporarily unavailable" }));
  });

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("failure-taxonomy", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const callFoundation = async (port) => {
      const response = await worker.fetch(new Request("http://localhost/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idea: "客户希望输入软件想法后自动得到完整开发前工程文档", model: "mock-development-model", provider: "OpenAI 兼容接口", baseUrl: `http://127.0.0.1:${port}/v1/chat/completions`, apiKey: "", stage: "foundation", checkpoint: {} }),
      }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });
      return response.json();
    };

    const parseFailure = await callFoundation(parseServer.port);
    assert.equal(parseFailure.mode, "error");
    assert.equal(parseFailure.failureKind, "parse_error");
    const schemaFailure = await callFoundation(schemaServer.port);
    assert.equal(schemaFailure.mode, "error");
    assert.equal(schemaFailure.failureKind, "schema_error");
    const connectionFailure = await callFoundation(connectionServer.port);
    assert.equal(connectionFailure.mode, "fallback");
    assert.equal(connectionFailure.failureKind, "connection_error");
  } finally {
    await Promise.all([parseServer.server, schemaServer.server, connectionServer.server].map((server) => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))));
  }
});

test("staged engineering system batch uses one semantic contract and normalizes API examples", async () => {
  const product = productPayload();
  let attempts = 0;
  const server = createServer(async (request, response) => {
    attempts += 1;
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = body.messages?.[0]?.content ?? body.input ?? "";
    assert.match(prompt, /requestExample\/responseExample 必须是合法 JSON 对象\/数组/);
    let content;
    if (attempts === 1) {
      const invalid = engineeringSystemPayload();
      invalid.engineering.frontend.push({ ...invalid.engineering.frontend[0], id: "FE-005", responsibility: "无效条目" });
      invalid.engineering.backend[3].failureHandling = "模型错误";
      invalid.engineering.apiContracts[2].errors[1].when = "模型错误";
      content = JSON.stringify(invalid);
    } else {
      assert.match(prompt, /优先只返回以下形式的 JSON/);
      content = JSON.stringify({ repairs: [
        { path: "engineering.backend[3].failureHandling", value: "当下游服务失败、超时或不可用时保留输入、记录错误并支持重试或人工接管" },
        { path: "engineering.apiContracts[2].errors[1].when", value: "当模型请求超时或下游服务暂时不可用时触发" },
      ] });
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("engineering-system-contract", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const response = await worker.fetch(new Request("http://localhost/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idea: "客户希望输入软件想法后自动得到完整开发前工程文档",
        model: "mock-development-model",
        provider: "OpenAI 兼容接口",
        baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
        apiKey: "",
        stage: "engineering-system",
        checkpoint: { ...product, engineering: { ...engineeringSystemPayload().engineering, ...engineeringQualityPayload().engineering } },
      }),
    }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.mode, "partial", JSON.stringify(payload));
    assert.equal(payload.stage, "engineering-system");
    assert.equal(payload.completedStageCount, 7);
    assert.equal(attempts, 2, JSON.stringify(payload));
    assert.equal(payload.checkpoint.engineering.frontend.length, 4);
    assert.equal(payload.checkpoint.engineering.apiContracts.length, 3);
    assert.equal(typeof payload.checkpoint.engineering.apiContracts[0].requestExample, "string");
    assert.equal(payload.checkpoint.engineering.apiContracts[0].requestExample, JSON.stringify({ projectId: "prj_demo", requestId: "req_demo", payloadData: "example-payload" }));
    assert.equal(payload.checkpoint.engineering.apiContracts[0].responseExample, JSON.stringify({ statusCode: 202, resultData: "accepted", readinessData: "pending" }));
    assert.equal(payload.checkpoint.engineering.apiContracts[0].errors[0].when, "当请求字段缺失、类型错误或格式不符合契约时触发");
    assert.equal(payload.checkpoint.engineering.nonFunctionalRequirements[0].category, "性能");
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("staged engineering operations accepts concise task category labels", async () => {
  const product = productPayload();
  let attempts = 0;
  const server = createServer(async (request, response) => {
    attempts += 1;
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = body.messages?.[0]?.content ?? body.input ?? "";
    assert.match(prompt, /允许 `ai`、`qa`、`ui` 等两字符类别/);
    assert.match(prompt, /每一个 requirement、MVP feature、prototype screen、API、数据实体、测试用例和任务都至少要出现在一条 traceability/);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(engineeringOperationsPayload()) } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("engineering-operations-contract", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const response = await worker.fetch(new Request("http://localhost/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idea: "客户希望输入软件想法后自动得到完整开发前工程文档",
        model: "mock-development-model",
        provider: "OpenAI 兼容接口",
        baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
        apiKey: "",
        stage: "engineering-operations",
        checkpoint: { ...product, engineering: { ...engineeringSystemPayload().engineering, ...engineeringQualityPayload().engineering } },
      }),
    }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.mode, "partial", JSON.stringify(payload));
    assert.equal(attempts, 1);
    assert.equal(payload.checkpoint.engineering.tasks[3].type, "ai");
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("staged engineering operations repairs traceability coverage gaps before saving", async () => {
  const product = productPayload();
  const operations = engineeringOperationsPayload().engineering;
  const brokenOperations = {
    ...operations,
    traceability: operations.traceability.filter((trace) => trace.taskId !== "TASK-003" && !trace.testIds.includes("TEST-002")),
  };
  const prompts = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = body.messages?.[0]?.content ?? body.input ?? "";
    prompts.push(prompt);
    const content = prompt.includes("工程追踪引用修复请求")
      ? JSON.stringify({ engineering: operations })
      : JSON.stringify({ engineering: brokenOperations });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("engineering-operations-traceability", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const response = await worker.fetch(new Request("http://localhost/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idea: "客户希望输入软件想法后自动得到完整开发前工程文档",
        model: "mock-development-model",
        provider: "OpenAI 兼容接口",
        baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
        apiKey: "",
        stage: "engineering-operations",
        checkpoint: { ...product, engineering: { ...engineeringSystemPayload().engineering, ...engineeringQualityPayload().engineering } },
      }),
    }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });

    const payload = await response.json();
    assert.equal(payload.mode, "partial", JSON.stringify(payload));
    assert.equal(payload.checkpoint.engineering.traceability.length, operations.traceability.length);
    assert.equal(prompts.length, 1);
    assert.ok(!prompts[0].includes("工程追踪引用修复请求"));
    assert.ok(payload.checkpoint.engineering.traceability.some((trace) => trace.testIds.includes("TEST-002")));
    assert.ok(payload.checkpoint.engineering.traceability.some((trace) => trace.taskId === "TASK-003"));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("staged engineering operations deterministically repairs conflicting traceability relationships", async () => {
  const product = productPayload();
  const operations = engineeringOperationsPayload().engineering;
  const brokenOperations = {
    ...operations,
    traceability: operations.traceability.map((trace, index) => index === 6 ? { ...trace, requirementId: "AC-001", screenId: "overview" } : trace),
  };
  const prompts = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    prompts.push(body.messages?.[0]?.content ?? body.input ?? "");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ engineering: brokenOperations }) } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("engineering-operations-conflicting-traceability", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const response = await worker.fetch(new Request("http://localhost/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idea: "客户希望输入软件想法后自动得到完整开发前工程文档",
        model: "mock-development-model",
        provider: "OpenAI 兼容接口",
        baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
        apiKey: "",
        stage: "engineering-operations",
        checkpoint: { ...product, engineering: { ...engineeringSystemPayload().engineering, ...engineeringQualityPayload().engineering } },
      }),
    }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.mode, "partial", JSON.stringify(payload));
    assert.equal(prompts.length, 1);
    assert.ok(!prompts[0].includes("工程追踪引用修复请求"));
    assert.ok(!payload.checkpoint.engineering.traceability.some((trace) => trace.requirementId === "AC-001" && trace.featureId === "FEAT-002"));
    assert.ok(!payload.checkpoint.engineering.traceability.some((trace) => trace.screenId === "overview" && trace.featureId === "FEAT-002"));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("staged engineering operations merges duplicate traceability rows before reference repair", async () => {
  const product = productPayload();
  const operations = engineeringOperationsPayload().engineering;
  const duplicateOperations = {
    ...operations,
    traceability: [...operations.traceability, { ...operations.traceability[0], testIds: [...operations.traceability[0].testIds] }],
  };
  const prompts = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    prompts.push(body.messages?.[0]?.content ?? body.input ?? "");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ engineering: duplicateOperations }) } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("engineering-operations-dedup", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const response = await worker.fetch(new Request("http://localhost/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idea: "客户希望输入软件想法后自动得到完整开发前工程文档",
        model: "mock-development-model",
        provider: "OpenAI 兼容接口",
        baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
        apiKey: "",
        stage: "engineering-operations",
        checkpoint: { ...product, engineering: { ...engineeringSystemPayload().engineering, ...engineeringQualityPayload().engineering } },
      }),
    }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.mode, "partial", JSON.stringify(payload));
    assert.equal(payload.checkpoint.engineering.traceability.length, operations.traceability.length);
    assert.equal(prompts.length, 1);
    assert.ok(!prompts[0].includes("工程追踪引用修复请求"));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("audit deterministically repairs missing prototype and requirement trace coverage", async () => {
  const product = productPayload();
  const operations = engineeringOperationsPayload().engineering;
  const brokenTraceability = operations.traceability.map((trace) => trace.screenId === "engineering" ? { ...trace, screenId: "overview" } : trace);
  const checkpoint = {
    ...product,
    engineering: {
      ...engineeringDocumentsPayload().engineering,
      ...engineeringSystemPayload().engineering,
      ...engineeringQualityPayload().engineering,
      ...operations,
      traceability: brokenTraceability,
    },
  };
  let requests = 0;
  const server = createServer(async (_request, response) => {
    requests += 1;
    response.writeHead(500, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "不应调用模型修复" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("audit-trace-coverage", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const response = await worker.fetch(new Request("http://localhost/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idea: product.idea,
        model: "mock-development-model",
        provider: "OpenAI 兼容接口",
        baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
        apiKey: "",
        stage: "audit",
        checkpoint,
      }),
    }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.mode, "model", JSON.stringify(payload));
    assert.equal(requests, 0);
    assert.equal(payload.project.readiness.status, "ready");
    assert.ok(payload.project.engineering.traceability.some((trace) => trace.screenId === "engineering"));
    assert.ok(payload.project.engineering.traceability.some((trace) => trace.featureId === "FEAT-005"));
    assert.ok(payload.project.engineering.traceability.some((trace) => trace.requirementId === "AC-005"));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("audit preserves validated fields when a repair returns only a nested field", async () => {
  const product = productPayload();
  const system = engineeringSystemPayload().engineering;
  const quality = engineeringQualityPayload().engineering;
  const operations = engineeringOperationsPayload().engineering;
  const checkpoint = {
    ...product,
    brief: { ...product.brief, goal: "一个完全无关的项目目标陈述，无法回溯需求" },
    engineering: {
      ...engineeringDocumentsPayload().engineering,
      ...system,
      ...quality,
      ...operations,
      stateModels: [{
        ...system.stateModels[0],
        transitions: [{ ...system.stateModels[0].transitions[0], to: "missing-state" }, ...system.stateModels[0].transitions.slice(1)],
      }],
      traceability: [...operations.traceability.slice(0, -1), operations.traceability[0]],
    },
  };
  let attempts = 0;
  const server = createServer(async (request, response) => {
    attempts += 1;
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = body.messages?.[0]?.content ?? body.input ?? "";
    let content;
    if (prompt.includes("当前阶段：decompose")) {
      content = JSON.stringify({ changes: { decomposition: product.decomposition } });
    } else if (prompt.includes("当前阶段：brief")) {
      content = JSON.stringify({ changes: { brief: { goal: product.brief.goal } } });
    } else if (prompt.includes("当前阶段：docs")) {
      content = JSON.stringify({ changes: { engineering: {
        stateModels: [{ id: "STATE-001", transitions: [{ ...system.stateModels[0].transitions[0], to: "queued" }] }],
        traceability: operations.traceability,
      } } });
    } else {
      content = JSON.stringify({ changes: {} });
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("audit-partial-repair", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const response = await worker.fetch(new Request("http://localhost/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idea: product.idea,
        model: "mock-development-model",
        provider: "OpenAI 兼容接口",
        baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
        apiKey: "",
        stage: "audit",
        checkpoint,
      }),
    }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.mode, "model", JSON.stringify(payload));
    assert.equal(payload.project.brief.problem, product.brief.problem);
    assert.equal(payload.project.brief.goal, product.brief.goal);
    assert.equal(payload.project.engineering.stateModels[0].name, system.stateModels[0].name);
    assert.equal(payload.project.engineering.stateModels[0].transitions[0].to, "queued");
    assert.equal(payload.project.engineering.traceability.length, 10);
    assert.ok(attempts >= 3);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("audit safely repairs readiness input/output and goal-link gaps without confirming open questions", async () => {
  const product = productPayload();
  const checkpoint = {
    ...product,
    brief: { ...product.brief, goal: "一个完全无关的项目目标陈述，无法回溯需求" },
    decomposition: { ...product.decomposition, inputs: ["客户输入的软件想法"], outputs: ["系统输出的工程结果"] },
    users: product.users.map((user) => {
      const copy = { ...user };
      delete copy.primary;
      return copy;
    }),
    engineering: {
      ...engineeringDocumentsPayload().engineering,
      ...engineeringSystemPayload().engineering,
      ...engineeringQualityPayload().engineering,
      ...engineeringOperationsPayload().engineering,
    },
  };
  let attempts = 0;
  const server = createServer(async (request, response) => {
    attempts += 1;
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = body.messages?.[0]?.content ?? body.input ?? "";
    const changes = prompt.includes("当前阶段：decompose")
      ? { decomposition: checkpoint.decomposition }
      : prompt.includes("当前阶段：brief")
        ? { brief: checkpoint.brief }
        : prompt.includes("当前阶段：users")
          ? { users: checkpoint.users }
        : {};
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ changes }) } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("audit-safe-repair", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const response = await worker.fetch(new Request("http://localhost/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idea: product.idea,
        model: "mock-development-model",
        provider: "OpenAI 兼容接口",
        baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`,
        apiKey: "",
        stage: "audit",
        checkpoint,
      }),
    }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.mode, "model", JSON.stringify(payload));
    assert.equal(attempts, 3);
    assert.equal(payload.project.readiness.status, "ready");
    assert.ok(payload.project.decomposition.inputs[0].includes("待客户补充"));
    assert.ok(payload.project.decomposition.outputs[0].includes("待客户确认"));
    assert.ok(payload.project.brief.goal.includes(product.decomposition.goal.slice(0, 12)));
    assert.equal(payload.project.users.filter((user) => user.primary === true).length, 1);
    assert.deepEqual(payload.project.decomposition.openQuestions, product.decomposition.openQuestions);
    assert.ok(payload.project.readiness.issues.length > 0);
    assert.ok(payload.project.readiness.issues.every((issue) => issue.id === "REQ-OPEN-QUESTIONS" && issue.status === "warning"));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("engineering documents use a registry, repair one document, and preserve completed documents", async () => {
  const product = productPayload();
  const emptyEngineering = {
    documents: [], directory: [], architectureDecisions: [], frontend: [], backend: [], apiContracts: [], dataEntities: [], stateModels: [], nonFunctionalRequirements: [], aiPlan: [], security: [],
    testing: { strategy: "", levels: [], entryCriteria: [], exitCriteria: [], cases: [], evaluation: [] },
    deployment: { environments: [], configuration: [], pipeline: [], observability: [], rollback: [], backupAndRecovery: [], incidentResponse: [] },
    tasks: [], traceability: [],
  };
  const initialCheckpoint = { ...product, engineering: emptyEngineering };
  const plans = Array.from({ length: 12 }, (_, index) => ({
    id: `DOC-${String(index + 1).padStart(3, "0")}`,
    title: `第 ${index + 1} 份工程基线文档`,
    type: `TYPE-${String(index + 1).padStart(2, "0")}`,
    version: "0.1.0",
    audience: "产品、研发、测试和交付团队",
    purpose: `定义第 ${index + 1} 类工程决策的输入、处理、输出、异常边界和验证证据，支持团队据此评审和实施。`,
    inputs: ["已通过校验的需求和产品设计结果"],
    outputs: index === 3 ? ["可以独立评审和追踪的工程基线文档", "可执行研发文档"] : ["可以独立评审和追踪的工程基线文档"],
    sectionHeadings: ["目标与范围", "输入与依赖", "处理与规则", "异常与边界", "验证与交付"],
    status: "to_confirm",
  }));
  const registry = {
    engineering: {
      documentBriefs: plans.map(({ id, audience, purpose, inputs, outputs }) => ({ id, audience, purpose, inputs, outputs })),
      directory: ["app/ 页面与路由", "components/ 交互组件", "domain/ 领域规则", "server/ 服务编排", "api/ 接口契约", "db/ 数据访问", "ai/ 模型适配", "tests/ 自动化测试"],
      architectureDecisions: [1, 2, 3].map((index) => ({ id: `ADR-00${index}`, title: `架构决策 ${index}`, status: "to_confirm", context: "当前项目需要在未知业务边界下保持模块可替换并支持验证", decision: "采用分层结构和稳定契约隔离页面、业务、数据与模型调用", alternatives: ["直接在页面中组合所有业务和模型调用逻辑"], consequences: ["边界更清晰但需要维护显式接口和版本变更记录"] })),
    },
  };
  const structuredDocument = (plan) => ({
    document: {
      id: plan.id, title: plan.title, type: plan.type, version: plan.version, audience: plan.audience, purpose: plan.purpose,
      inputs: plan.inputs, outputs: plan.outputs,
      sections: plan.sectionHeadings.map((heading, index) => ({
        heading,
        scope: `${plan.id} 的${heading}适用于开发前评审和后续实施变更控制`,
        inputs: [`读取${plan.id}已确认的客户输入、需求编号和版本信息`],
        processingRules: [`按照${plan.id}第 ${index + 1} 章规则校验字段、状态和引用关系`, `发现信息不足时记录待确认项并停止进入下一处理步骤`],
        outputs: [`输出${plan.id}第 ${index + 1} 章可评审的规则、状态和证据清单`],
        exceptions: ["模型返回字段缺失时保留原始响应并执行定点修复", "依赖信息未确认时保持草稿状态并转交人工处理"],
        boundaries: ["未经客户确认的建议不得标记为已经实现的业务事实"],
        verification: ["检查输入输出、异常边界、引用 ID 和验收证据均可定位"],
        checklist: ["输入来源明确", "异常处理完整", "验证证据可定位"],
        references: ["AC-001"],
      })),
      acceptance: [1, 2, 3, 4].map((index) => ({ condition: `完成第 ${index} 项文档评审条件检查`, expectedResult: "评审人员可以观察到明确结果和失败边界", evidence: "保存版本号、检查记录和对应需求引用" })),
      status: "to_confirm",
    },
  });
  let firstDocumentAttempts = 0;
  let lastDocumentPrompt = "";
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    const prompt = body.messages?.[0]?.content ?? body.input ?? "";
    let content;
    if (prompt.includes("固定文档蓝图")) {
      content = JSON.stringify(registry);
    } else {
      lastDocumentPrompt = prompt;
      const planJson = prompt.match(/当前文档注册项：(.+)\nreferences 只允许使用这些真实 ID：/s)?.[1];
      const plan = planJson ? JSON.parse(planJson) : plans[0];
      const valid = structuredDocument(plan);
      if (plan.id === "DOC-001" && firstDocumentAttempts++ === 0) {
        valid.document.acceptance[0].evidence = "";
      }
      content = JSON.stringify(valid);
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    workerUrl.searchParams.set("document-pipeline", `${process.pid}-${Date.now()}`);
    const { default: worker } = await import(workerUrl.href);
    const config = { idea: "客户希望输入软件想法后自动得到完整开发前工程文档", model: "mock-development-model", provider: "OpenAI 兼容接口", baseUrl: `http://127.0.0.1:${address.port}/v1/chat/completions`, apiKey: "" };
    const callStage = async (stage, checkpoint, documentIndex) => {
      const response = await worker.fetch(new Request("http://localhost/api/generate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...config, stage, checkpoint, ...(documentIndex === undefined ? {} : { documentIndex }) }) }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });
      return response.json();
    };

    const registryPayload = await callStage("engineering-document-registry", initialCheckpoint);
    assert.equal(registryPayload.mode, "partial", JSON.stringify(registryPayload));
    assert.equal(registryPayload.checkpoint.engineering.documentRegistry.length, 12);
    assert.deepEqual(registryPayload.checkpoint.engineering.documentRegistry.map((item) => item.type), ["PRD", "USE-CASE", "FLOW", "PROTOTYPE", "ARCH", "MODULE", "API", "DATA", "AI-SECURITY", "TEST", "OPS", "PLAN-TRACE"]);
    assert.equal(registryPayload.checkpoint.engineering.documentRegistry[1].sectionHeadings[0], "角色");
    assert.equal(registryPayload.checkpoint.engineering.documentRegistry[1].sectionHeadings[0].length, 2);
    assert.equal(registryPayload.checkpoint.engineering.documentRegistry[3].outputs[1], "可执行研发文档");
    assert.equal(registryPayload.checkpoint.engineering.documents.length, 0);

    const firstPayload = await callStage("engineering-document", registryPayload.checkpoint, 0);
    assert.equal(firstPayload.mode, "partial", JSON.stringify(firstPayload));
    assert.equal(firstDocumentAttempts, 2);
    assert.equal(firstPayload.checkpoint.engineering.documents.length, 1);
    assert.match(firstPayload.checkpoint.engineering.documents[0].sections[0].content, /输入：/);
    assert.match(firstPayload.checkpoint.engineering.documents[0].sections[0].content, /处理规则：/);
    assert.match(firstPayload.checkpoint.engineering.documents[0].sections[0].content, /输出：/);
    assert.match(firstPayload.checkpoint.engineering.documents[0].sections[0].content, /异常处理：/);
    assert.ok(firstPayload.checkpoint.engineering.documents[0].audience.length >= 12);
    assert.ok(firstPayload.checkpoint.engineering.documents[0].purpose.length >= 24);
    assert.ok(firstPayload.checkpoint.engineering.documents[0].inputs.every((item) => item.length >= 12));
    assert.ok(firstPayload.checkpoint.engineering.documents[0].outputs.every((item) => item.length >= 12));
    assert.ok(firstPayload.checkpoint.engineering.documents[0].acceptance.every((item) => item.length >= 12));

    let completedPayload = firstPayload;
    for (let index = 1; index < plans.length; index += 1) {
      completedPayload = await callStage("engineering-document", completedPayload.checkpoint, index);
      assert.equal(completedPayload.mode, "partial", JSON.stringify(completedPayload));
      assert.equal(completedPayload.checkpoint.engineering.documents.length, index + 1);
      assert.deepEqual(completedPayload.checkpoint.engineering.documents[0], firstPayload.checkpoint.engineering.documents[0]);
    }
    assert.deepEqual(completedPayload.checkpoint.engineering.documents.map((item) => item.id), plans.map((item) => item.id));
    const engineeringBaseline = { ...completedPayload.checkpoint.engineering, ...engineeringSystemPayload().engineering, ...engineeringQualityPayload().engineering, ...engineeringOperationsPayload().engineering };
    const contractResponse = await worker.fetch(new Request("http://localhost/api/generate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...config, workflowVersion: 2, stage: "engineering-document", nextBatch: 12, documentIndex: 0, checkpoint: { ...completedPayload.checkpoint, _workflow: { version: 2 }, engineering: engineeringBaseline } }) }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });
    const contractDocument = await contractResponse.json();
    assert.equal(contractDocument.mode, "partial", JSON.stringify(contractDocument));
    assert.match(lastDocumentPrompt, /工程基线（必须保持接口字段、实体、状态和业务规则一致/);
    assert.ok(lastDocumentPrompt.includes(JSON.stringify(engineeringBaseline.apiContracts)), "document model must receive the real API contract baseline");
    assert.deepEqual(contractDocument.checkpoint.engineering.apiContracts, engineeringBaseline.apiContracts, "writing a document must preserve the agreed contracts");
    assert.ok(completedPayload.checkpoint.engineering.documents.every((document) => document.sections.length === 5 && document.sections.every((section) => section.content.length >= 80 && /输入：/.test(section.content) && /异常处理：/.test(section.content))));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("workflow v2 requires review before downstream generation and records actual usage", async () => {
  let calls = 0;
  const product = productPayload();
  const server = createServer(async (request, response) => {
    for await (const chunk of request) { void chunk; /* consume the model request */ }
    calls += 1;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ flow: product.flow }) } }], usage: { prompt_tokens: 123, completion_tokens: 45 } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { default: worker } = await import(`../dist/server/index.js?v2-gates=${Date.now()}`);
    const config = { idea: "客户希望输入软件想法后自动得到完整开发前工程文档", model: "mock-development-model", provider: "OpenAI 兼容接口", baseUrl: `http://127.0.0.1:${server.address().port}/v1/chat/completions`, workflowVersion: 2, stage: "flow", nextBatch: 4, checkpoint: { ...product, _workflow: { version: 2 } } };
    const post = (body) => worker.fetch(new Request("http://localhost/api/generate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });
    const blocked = await post(config);
    assert.equal(blocked.status, 409);
    assert.equal((await blocked.json()).reviewGate, "requirements");
    assert.equal(calls, 0, "unconfirmed requirements must not trigger a model call");
    const confirmed = await post({ ...config, confirmedGate: "requirements" });
    const result = await confirmed.json();
    assert.equal(result.mode, "partial", JSON.stringify(result));
    assert.deepEqual(result.checkpoint._workflow.approvals, ["requirements"]);
    assert.equal(result.checkpoint._workflow.metrics[0].calls[0].inputTokens, 123);
    assert.equal(result.checkpoint._workflow.metrics[0].calls[0].outputTokens, 45);
    assert.equal(calls, 1);
    const professional = { ...config, professionalDelivery: true, confirmedGate: "requirements" };
    const undecided = await post(professional);
    assert.equal(undecided.status, 409);
    assert.equal((await undecided.json()).reviewGate, "requirements");
    assert.equal(calls, 1, "missing professional decisions must not trigger a model call");
    const requirementDecisions = product.decomposition.openQuestions.map((question, index) => ({ id: `Q-${String(index + 1).padStart(3, "0")}`, question, blocking: true, status: "assumption", conclusion: "按内部团队使用的假设进行方案设计，业务评审时核对", impact: "接口和数据访问仅限授权内部成员，需要验收权限边界" }));
    const reviewed = await post({ ...professional, requirementDecisions });
    const reviewedResult = await reviewed.json();
    assert.equal(reviewedResult.mode, "partial", JSON.stringify(reviewedResult));
    assert.equal(reviewedResult.checkpoint._workflow.professionalDelivery, true);
    assert.deepEqual(reviewedResult.checkpoint._workflow.requirementDecisions, requirementDecisions);
    assert.equal(calls, 2);
    const productBlocked = await post({ ...config, stage: "tech", nextBatch: 7 });
    assert.equal(productBlocked.status, 409);
    assert.equal((await productBlocked.json()).reviewGate, "product");
    assert.equal(calls, 2);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("workflow v2 generates system contracts before document bodies and rejects the legacy cursor", async () => {
  let calls = 0;
  const server = createServer(async (request, response) => {
    for await (const chunk of request) { void chunk; /* consume the model request */ }
    calls += 1;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(engineeringSystemPayload()) } }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { default: worker } = await import(`../dist/server/index.js?v2-order=${Date.now()}`);
    const body = { idea: "客户希望输入软件想法后自动得到完整开发前工程文档", model: "mock-development-model", provider: "OpenAI 兼容接口", baseUrl: `http://127.0.0.1:${server.address().port}/v1/chat/completions`, workflowVersion: 2, stage: "engineering-system", checkpoint: { ...productPayload(), _workflow: { version: 2, approvals: ["requirements", "product"] } } };
    const post = (nextBatch) => worker.fetch(new Request("http://localhost/api/generate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, nextBatch }) }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });
    assert.equal((await post(21)).status, 400, "v1 engineering-system cursor must not be reinterpreted as v2");
    assert.equal(calls, 0);
    const response = await post(9);
    const result = await response.json();
    assert.equal(result.mode, "partial", JSON.stringify(result));
    assert.ok(result.checkpoint.engineering.apiContracts.length > 0);
    assert.equal((result.checkpoint.engineering.documents ?? []).length, 0);
    assert.equal(calls, 1);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test("MVP missing acceptance coverage is repaired without changing upstream requirements and stays blocked after failed repair", async () => {
  for (const succeeds of [true, false]) {
    const product = productPayload();
    const incomplete = structuredClone(product.features);
    for (const feature of incomplete) feature.requirementIds = feature.requirementIds.filter((id) => id !== "AC-004");
    // Retain valid field shape so this exercises cross-reference repair.
    for (const feature of incomplete) if (!feature.requirementIds.length) feature.requirementIds = ["AC-001"];
    let calls = 0;
    let repairPrompt = "";
    const server = createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      calls += 1;
      if (calls > 1) repairPrompt = body.messages?.[0]?.content ?? body.input ?? "";
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ features: calls > 1 && succeeds ? product.features : incomplete, decomposition: { acceptanceCriteria: [] } }) } }] }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { default: worker } = await import(`../dist/server/index.js?feature-repair=${succeeds}-${Date.now()}`);
      const response = await worker.fetch(new Request("http://localhost/api/generate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idea: "客户希望输入软件想法后自动得到完整开发前工程文档", model: "mock-development-model", provider: "OpenAI 兼容接口", baseUrl: `http://127.0.0.1:${server.address().port}/v1/chat/completions`, workflowVersion: 2, stage: "features", nextBatch: 5, checkpoint: { ...product, _workflow: { version: 2, approvals: ["requirements"] } } }) }), { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } }, { waitUntil() {}, passThroughOnException() {} });
      const result = await response.json();
      assert.match(repairPrompt, /AC-004/);
      if (succeeds) {
        assert.equal(result.mode, "partial", JSON.stringify(result));
        assert.equal(calls, 2);
        assert.deepEqual(result.checkpoint.decomposition.acceptanceCriteria, product.decomposition.acceptanceCriteria);
        assert.ok(result.checkpoint.features.some((feature) => feature.requirementIds.includes("AC-004")));
      } else {
        assert.equal(result.mode, "error", JSON.stringify(result));
        assert.equal(calls, 3);
        assert.ok(result.issues.some((item) => item.message.includes("AC-004")));
      }
    } finally { await new Promise((resolve) => server.close(resolve)); }
  }
});
