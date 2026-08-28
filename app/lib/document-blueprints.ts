export type DocumentBlueprint = {
  id: string;
  title: string;
  type: string;
  sectionHeadings: readonly string[];
};

export type DocumentBrief = {
  id: string;
  audience: string;
  purpose: string;
  inputs: string[];
  outputs: string[];
};

export const documentBlueprints: readonly DocumentBlueprint[] = [
  { id: "DOC-001", title: "产品需求基线 PRD", type: "PRD", sectionHeadings: ["项目概述", "目标范围", "用户场景", "功能规则", "验收标准"] },
  { id: "DOC-002", title: "用户故事与用例规格", type: "USE-CASE", sectionHeadings: ["角色", "前置条件", "主流程", "异常流程", "验收证据"] },
  { id: "DOC-003", title: "核心业务流程规格", type: "FLOW", sectionHeadings: ["流程概述", "状态转换", "输入输出", "异常恢复", "验证方式"] },
  { id: "DOC-004", title: "原型与交互规格", type: "PROTOTYPE", sectionHeadings: ["页面结构", "组件规范", "交互规则", "页面状态", "可访问性"] },
  { id: "DOC-005", title: "系统架构设计", type: "ARCH", sectionHeadings: ["架构", "分层边界", "依赖关系", "关键决策", "演进约束"] },
  { id: "DOC-006", title: "前后端模块设计", type: "MODULE", sectionHeadings: ["模块总览", "前端模块", "后端模块", "失败处理", "测试策略"] },
  { id: "DOC-007", title: "API 接口契约", type: "API", sectionHeadings: ["接口", "请求契约", "响应契约", "错误处理", "幂等限流"] },
  { id: "DOC-008", title: "数据模型与生命周期", type: "DATA", sectionHeadings: ["数据", "实体字段", "关系索引", "生命周期", "迁移留存"] },
  { id: "DOC-009", title: "AI 与安全设计", type: "AI-SECURITY", sectionHeadings: ["AI方案", "模型边界", "安全控制", "风险治理", "评估监控"] },
  { id: "DOC-010", title: "测试与质量评估", type: "TEST", sectionHeadings: ["测试", "测试分层", "用例设计", "进入退出", "自动化证据"] },
  { id: "DOC-011", title: "部署与运行手册", type: "OPS", sectionHeadings: ["部署", "环境配置", "发布回滚", "可观测性", "事故恢复"] },
  { id: "DOC-012", title: "实施计划与需求追踪", type: "PLAN-TRACE", sectionHeadings: ["计划", "任务拆分", "依赖排期", "追踪矩阵", "完成定义"] },
] as const;

export function createDocumentRegistry(briefs: readonly DocumentBrief[]) {
  const briefById = new Map(briefs.map((brief) => [brief.id, brief]));
  return documentBlueprints.map((blueprint) => {
    const brief = briefById.get(blueprint.id);
    if (!brief) throw new Error(`缺少文档语义说明：${blueprint.id}`);
    return {
      ...blueprint,
      sectionHeadings: [...blueprint.sectionHeadings],
      version: "0.1.0",
      audience: brief.audience,
      purpose: brief.purpose,
      inputs: brief.inputs,
      outputs: brief.outputs,
      status: "to_confirm" as const,
    };
  });
}
