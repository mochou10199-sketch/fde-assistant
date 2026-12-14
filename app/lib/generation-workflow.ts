// Version 1 remains available for previously saved jobs; never reinterpret an old cursor.
export type WorkflowVersion = 1 | 2;
export type GenerationDepth = "evaluation" | "delivery";
export type ReviewGate = "requirements" | "product";
export const BATCH_TIMEOUT_MS = 420_000;
export const SERVER_BATCH_BUDGET_MS = 400_000;
const productBatches = [
  { stage: "foundation", phaseIndex: 0, completedStageCount: 1, message: "正在建立需求事实、目标、输入输出和边界骨架" },
  { stage: "people", phaseIndex: 2, completedStageCount: 2, message: "正在生成角色与用户画像" },
  { stage: "scenarios", phaseIndex: 2, completedStageCount: 3, message: "正在生成业务场景和验收条件" },
  { stage: "flow", phaseIndex: 3, completedStageCount: 4, message: "正在生成核心用户流程" },
  { stage: "features", phaseIndex: 4, completedStageCount: 5, message: "正在生成 MVP 功能和边界" },
  { stage: "prototype", phaseIndex: 5, completedStageCount: 6, message: "正在生成原型规格" },
  { stage: "tech", phaseIndex: 6, completedStageCount: 7, message: "正在评估技术可行性" },
  { stage: "engineering-document-registry", phaseIndex: 7, completedStageCount: 7, message: "正在规划文档目录和架构决策" },
] as const;
const documents = Array.from({ length: 12 }, (_, documentIndex) => ({ stage: "engineering-document" as const, documentIndex, phaseIndex: 7, completedStageCount: 7, message: `正在编写工程文档 ${documentIndex + 1} / 12` }));
const contracts = [
  { stage: "engineering-system", phaseIndex: 7, completedStageCount: 7, message: "正在确定模块、接口、数据和状态契约" },
  { stage: "engineering-quality", phaseIndex: 7, completedStageCount: 7, message: "正在确定测试、安全和 AI 质量方案" },
  { stage: "engineering-operations", phaseIndex: 7, completedStageCount: 7, message: "正在确定部署、任务和追踪矩阵" },
] as const;
const audit = { stage: "audit", phaseIndex: 7, completedStageCount: 8, message: "正在执行最终开发准入审计" } as const;
export const legacyPipeline = [...productBatches, ...documents, ...contracts, audit];
export const deliveryPipeline = [...productBatches, ...contracts, ...documents, audit];
export type PipelineStage = typeof deliveryPipeline[number]["stage"];
export function pipelineFor(version: WorkflowVersion) { return version === 1 ? legacyPipeline : deliveryPipeline; }
export function workflowVersion(checkpoint: Record<string, unknown>): WorkflowVersion {
  const meta = checkpoint._workflow;
  return meta && typeof meta === "object" && "version" in meta && meta.version === 2 ? 2 : 1;
}
export function reviewGate(nextBatch: number, version: WorkflowVersion): ReviewGate | null {
  return version === 2 ? nextBatch === 3 ? "requirements" : nextBatch === 6 ? "product" : null : null;
}
export function batchIndex(stage: PipelineStage, documentIndex: number | undefined, version: WorkflowVersion) {
  return pipelineFor(version).findIndex((batch) => batch.stage === stage && (stage !== "engineering-document" || ("documentIndex" in batch && batch.documentIndex === documentIndex)));
}

export function pendingReviewGate(nextBatch: number, checkpoint: Record<string, unknown>): ReviewGate | null {
  const gate = reviewGate(nextBatch, workflowVersion(checkpoint));
  const meta = checkpoint._workflow;
  const approvals = meta && typeof meta === "object" && "approvals" in meta ? meta.approvals : null;
  return gate && Array.isArray(approvals) && approvals.includes(gate) ? null : gate;
}
