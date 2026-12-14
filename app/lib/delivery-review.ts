import type { Project } from "./project-types";

export type RequirementDecision = { id: string; question: string; blocking: boolean; status: "unresolved" | "answered" | "assumption" | "deferred"; conclusion: string; impact: string };
export type SemanticFinding = { id: string; category: string; severity: "blocker" | "warning"; message: string; leftRef: string; leftEvidence: string; rightRef: string; rightEvidence: string; recommendation: string; disposition: "open" | "accepted_risk" | "false_positive"; resolution: string };
export type RiskValidation = { id: string; risk: string; method: string; passCriteria: string; requiredInputs: string; fallback: string; status: "unverified" | "verified" | "accepted_risk"; evidence: string };
export type DeliveryReview = { version: 1; revision: string; requirementDecisions: RequirementDecision[]; semantic: { status: "not_run" | "completed"; checkedAt: string; findings: SemanticFinding[]; failureReason?: string; unverifiedFindings?: string[] }; riskValidations: RiskValidation[]; approvals: { business: boolean; technical: boolean; reviewer: string; note: string; confirmedAt: string } };
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.length <= 10_000;
const texts = (item: Record<string, unknown>, keys: string[]) => keys.every((key) => text(item[key]));
export function initialDecisions(questions: readonly string[]): RequirementDecision[] {
  return questions.map((question, index) => ({ id: `Q-${String(index + 1).padStart(3, "0")}`, question, blocking: true, status: "unresolved", conclusion: "", impact: "" }));
}
export function deferUnansweredQuestions(questions: readonly string[], previous: readonly RequirementDecision[] = []): RequirementDecision[] {
  return initialDecisions(questions).map((item, index) => {
    const saved = previous[index];
    if (saved?.id === item.id && saved.question === item.question && (saved.status === "answered" || saved.status === "assumption") && saved.conclusion.trim() && saved.impact.trim()) return { ...saved };
    return { ...item, blocking: false, status: "deferred", conclusion: "用户选择按现有信息继续生成；本问题尚未回答，留待后续确认。", impact: "仅生成待评审方案，不将缺失信息视为客户事实；涉及本问题的设计必须标注待确认，实施前由相关人员核对。" };
  });
}
export function validateDecisions(value: unknown, questions: readonly string[]): value is RequirementDecision[] {
  return Array.isArray(value) && value.length === questions.length && value.every((item, index) => record(item) && item.id === `Q-${String(index + 1).padStart(3, "0")}` && item.question === questions[index] && typeof item.blocking === "boolean" && texts(item, ["conclusion", "impact"]) && ["unresolved", "answered", "assumption", "deferred"].includes(String(item.status)));
}
export function decisionBlockers(decisions: readonly RequirementDecision[]) {
  return decisions.filter((item) => item.status === "unresolved" || (item.blocking && item.status === "deferred") || (!item.conclusion.trim() || !item.impact.trim()));
}
export function businessRules(project: Project) {
  const rows = new Map<string, { id: string; rule: string; featureIds: string[]; requirementIds: string[]; apiIds: string[]; testIds: string[]; taskIds: string[] }>();
  for (const feature of project.features) for (const rule of feature.businessRules) {
    const key = rule.trim();
    const row = rows.get(key) ?? { id: `RULE-${String(rows.size + 1).padStart(3, "0")}`, rule: key, featureIds: [], requirementIds: [], apiIds: [], testIds: [], taskIds: [] };
    row.featureIds.push(feature.id); row.requirementIds.push(...feature.requirementIds);
    for (const trace of project.engineering.traceability.filter((item) => item.featureId === feature.id)) { row.apiIds.push(trace.apiId); row.testIds.push(...trace.testIds); row.taskIds.push(trace.taskId); }
    for (const field of ["featureIds", "requirementIds", "apiIds", "testIds", "taskIds"] as const) row[field] = [...new Set(row[field])];
    rows.set(key, row);
  }
  return [...rows.values()];
}
export function semanticSources(project: Project): Record<string, string> {
  const result: Record<string, string> = Object.create(null);
  const add = (id: string, value: unknown) => { if (!id || Object.hasOwn(result, id)) throw new Error(`审计对象 ID 重复：${id}`); result[id] = JSON.stringify(value); };
  project.features.forEach((item) => add(item.id, item));
  project.prototype.forEach((item) => add(item.id, item));
  project.decomposition.acceptanceCriteria.forEach((item) => add(item.id, item));
  project.engineering.apiContracts.forEach((item) => add(item.id, item));
  project.engineering.dataEntities.forEach((item) => add(`ENTITY:${item.name}`, item));
  project.engineering.stateModels.forEach((item) => add(item.id, item));
  project.engineering.security.forEach((item) => add(item.id, item));
  project.engineering.testing.cases.forEach((item) => add(item.id, item));
  project.engineering.tasks.forEach((item) => add(item.id, item));
  project.engineering.documents.forEach((item) => add(item.id, item));
  businessRules(project).forEach((item) => add(item.id, item));
  return result;
}
export function containsSemanticEvidence(source: string, evidence: string): boolean {
  if (evidence.trim().length < 4) return false;
  if (source.includes(evidence)) return true;
  // Compare original field text too: JSON encoding escapes quotes, newlines
  // and backslashes, which must not invalidate an exact quote of a field.
  const contains = (value: unknown): boolean => typeof value === "string" ? value.includes(evidence) : Array.isArray(value) ? value.some(contains) : record(value) ? Object.values(value).some(contains) : false;
  try { return contains(JSON.parse(source)); } catch { return false; }
}
export function validateSemanticFindings(value: unknown, sources: Record<string, string>): value is SemanticFinding[] {
  return Array.isArray(value) && value.length <= 40 && new Set(value.map((item) => record(item) ? item.id : null)).size === value.length && value.every((item) => record(item) && texts(item, ["id", "category", "message", "leftRef", "leftEvidence", "rightRef", "rightEvidence", "recommendation"]) && /^SEM-\d{3}$/.test(String(item.id)) && ["blocker", "warning"].includes(String(item.severity)) && typeof item.leftRef === "string" && typeof item.rightRef === "string" && item.leftRef !== item.rightRef && typeof item.leftEvidence === "string" && typeof item.rightEvidence === "string" && item.leftEvidence.trim().length >= 4 && item.rightEvidence.trim().length >= 4 && Object.hasOwn(sources, item.leftRef) && Object.hasOwn(sources, item.rightRef) && containsSemanticEvidence(sources[item.leftRef], item.leftEvidence) && containsSemanticEvidence(sources[item.rightRef], item.rightEvidence) && String(item.message).trim().length >= 8 && String(item.recommendation).trim().length >= 8);
}
export function createDeliveryReview(project: Project, decisions: RequirementDecision[] = []): DeliveryReview {
  return { version: 1, revision: project.provenance?.generatedAt ?? new Date().toISOString(), requirementDecisions: decisions, semantic: { status: "not_run", checkedAt: "", findings: [] }, riskValidations: project.tech.risks.map((risk, index) => ({ id: `RISK-${String(index + 1).padStart(3, "0")}`, risk, method: "", passCriteria: "", requiredInputs: "", fallback: "", status: "unverified", evidence: "" })), approvals: { business: false, technical: false, reviewer: "", note: "", confirmedAt: "" } };
}
export function createPendingDeliveryReview(project: Project, decisions: RequirementDecision[], response: unknown, reason: string): DeliveryReview {
  const review = createDeliveryReview(project, decisions);
  const sources = semanticSources(project);
  const findings = record(response) && Array.isArray(response.findings) ? response.findings.slice(0, 40) : [];
  const seen = new Set<string>();
  const valid: SemanticFinding[] = [];
  const unverified: string[] = [];
  findings.forEach((finding) => {
    if (validateSemanticFindings([finding], sources) && record(finding) && !seen.has(String(finding.id))) {
      seen.add(String(finding.id));
      valid.push({ ...(finding as SemanticFinding), disposition: "open", resolution: "" });
    } else unverified.push(JSON.stringify(finding).slice(0, 10_000));
  });
  review.semantic = { status: "not_run", checkedAt: new Date().toISOString(), findings: valid, failureReason: reason.slice(0, 10_000), unverifiedFindings: unverified };
  if (record(response) && Array.isArray(response.riskValidations)) {
    const plans = response.riskValidations;
    review.riskValidations = review.riskValidations.map((risk, index) => {
      const plan = plans[index];
      return record(plan) && plan.id === risk.id && plan.risk === risk.risk && texts(plan, ["method", "passCriteria", "requiredInputs", "fallback"]) && ["method", "passCriteria", "requiredInputs", "fallback"].every((key) => String(plan[key]).trim().length >= 8)
        ? { ...risk, method: String(plan.method), passCriteria: String(plan.passCriteria), requiredInputs: String(plan.requiredInputs), fallback: String(plan.fallback) } : risk;
    });
  }
  return review;
}
export function isDeliveryReview(value: unknown): value is DeliveryReview {
  if (!record(value) || value.version !== 1 || !text(value.revision) || !Array.isArray(value.requirementDecisions) || !validateDecisions(value.requirementDecisions, value.requirementDecisions.map((item) => record(item) ? String(item.question) : "")) || !record(value.semantic) || !["not_run", "completed"].includes(String(value.semantic.status)) || !text(value.semantic.checkedAt) || !Array.isArray(value.semantic.findings) || value.semantic.findings.length > 40 || !Array.isArray(value.riskValidations) || !record(value.approvals)) return false;
  if (value.semantic.failureReason !== undefined && !text(value.semantic.failureReason)) return false;
  if (value.semantic.unverifiedFindings !== undefined && (!Array.isArray(value.semantic.unverifiedFindings) || value.semantic.unverifiedFindings.length > 40 || !value.semantic.unverifiedFindings.every(text))) return false;
  if (!value.semantic.findings.every((item) => record(item) && texts(item, ["id", "category", "message", "leftRef", "leftEvidence", "rightRef", "rightEvidence", "recommendation", "resolution"]) && ["blocker", "warning"].includes(String(item.severity)) && ["open", "accepted_risk", "false_positive"].includes(String(item.disposition)))) return false;
  if (!value.riskValidations.every((item) => record(item) && texts(item, ["id", "risk", "method", "passCriteria", "requiredInputs", "fallback", "evidence"]) && ["unverified", "verified", "accepted_risk"].includes(String(item.status)))) return false;
  return typeof value.approvals.business === "boolean" && typeof value.approvals.technical === "boolean" && texts(value.approvals, ["reviewer", "note", "confirmedAt"]);
}
export function deliveryBlockers(review: DeliveryReview) {
  const blockers = decisionBlockers(review.requirementDecisions).map((item) => `${item.id}：关键需求问题尚未闭环`);
  if (review.semantic.status !== "completed") blockers.push("跨文档语义审计尚未完成，待开发人员核查");
  review.semantic.findings.forEach((item) => { if (item.disposition === "open" || !item.resolution.trim()) blockers.push(`${item.id}：请处理审计发现并记录理由`); if (item.severity === "blocker" && item.disposition === "accepted_risk") blockers.push(`${item.id}：阻断冲突不能作为风险直接接受，请修订方案`); });
  review.riskValidations.forEach((item) => { if (item.status === "unverified" || ![item.method, item.passCriteria, item.requiredInputs, item.fallback, item.evidence].every((value) => value.trim())) blockers.push(`${item.id}：请补齐验证计划，并记录验证证据或明确接受风险的理由`); });
  if (!review.approvals.business || !review.approvals.technical || !review.approvals.reviewer.trim() || !review.approvals.note.trim()) blockers.push("业务与技术评审及评审记录尚未完成");
  return blockers;
}

export function projectDeliveryBlockers(project: Project): string[] {
  const review = project.deliveryReview;
  if (!review) return [];
  const blockers = deliveryBlockers(review);
  if (!validateDecisions(review.requirementDecisions, project.decomposition.openQuestions)) blockers.push("需求问题记录与当前需求基线不匹配");
  if (review.revision !== project.provenance?.generatedAt) blockers.push("评审记录版本与当前方案不匹配，请重新生成与审计");
  try {
    if (!validateSemanticFindings(review.semantic.findings, semanticSources(project))) blockers.push("语义发现的引用或原文证据与当前方案不匹配");
  } catch {
    blockers.push("方案中的对象 ID 重复，请修订后重新审计");
  }
  if (review.riskValidations.length !== project.tech.risks.length || review.riskValidations.some((risk, index) => risk.risk !== project.tech.risks[index] || risk.id !== `RISK-${String(index + 1).padStart(3, "0")}`)) blockers.push("风险记录与当前技术风险清单不匹配");
  return blockers;
}
