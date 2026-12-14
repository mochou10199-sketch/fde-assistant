import type { Project } from "./project-types";
import { createEngineeringArtifacts } from "./engineering-artifacts";
import { businessRules, projectDeliveryBlockers } from "./delivery-review";
const json = (value: unknown) => JSON.stringify(value, null, 2);
const cell = (value: string) => value.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
const table = (headers: string[], rows: string[][]) => `| ${headers.join(" | ")} |\n| ${headers.map(() => "---").join(" | ")} |\n${rows.map((row) => `| ${row.map(cell).join(" | ")} |`).join("\n")}`;
const label = (value: string) => value.replace(/[<>[\]{}|`\\]/g, " ").replace(/"/g, "&quot;").replace(/[\r\n]+/g, " ");
const csv = (rows: string[][]) => rows.map((row) => row.map((value) => `"${(/^[\s]*[=+@-]/.test(value) ? "'" : "") + value.replace(/"/g, '""')}"`).join(",")).join("\r\n");
export function createDeliveryFiles(project: Project) {
  const artifacts = createEngineeringArtifacts(project);
  const review = project.deliveryReview;
  const rules = businessRules(project);
  const files: Array<{ path: string; content: string }> = [];
  const add = (path: string, content: string) => files.push({ path, content });
  add("contracts/openapi.json", json(artifacts.openapi));
  add("contracts/schemas.json", json(artifacts.schemas));
  add("contracts/VALIDATION-REPORT.json", json({ status: artifacts.issues.some((item) => item.severity === "blocker") ? "blocked" : "checks_passed", scope: "路由唯一性、字段唯一性、主键存在性、JSON 示例及已声明类型/必填字段；未知类型与鉴权原文需技术评审，不等于完整标准认证或真实接口测试。", issues: artifacts.issues }));
  add("review/REQUIREMENT-DECISIONS.md", `# 需求问题决策记录\n\n${review ? table(["ID", "问题", "关键阻断", "处理方式", "结论", "影响"], review.requirementDecisions.map((item) => [item.id, item.question, item.blocking ? "是" : "否", item.status, item.conclusion, item.impact])) : "旧版本尚未记录结构化需求决策，请在评审中补齐。"}`);
  add("review/BUSINESS-RULES.md", `# 统一业务规则与实现追踪\n\n规则正文来自功能定义；下游关联来自追踪矩阵，关联存在不代表语义已验证。\n\n${table(["规则", "正文", "功能", "验收", "API", "测试", "任务"], rules.map((row) => [row.id, row.rule, row.featureIds.join(", "), row.requirementIds.join(", "), row.apiIds.join(", "), row.testIds.join(", "), row.taskIds.join(", ")]))}`);
  add("review/SEMANTIC-AUDIT.md", `# 跨文档语义审计\n\n状态：${review?.semantic.status ?? "尚未执行"}；检查时间：${review?.semantic.checkedAt || "未记录"}。模型审计发现需人工处理，不是外部事实验证。\n\n${review?.semantic.failureReason ? `审计未完成原因：${review.semantic.failureReason}\n\n尚未通过证据校验的模型意见（供人工核查，不作为已成立的冲突）：\n${(review.semantic.unverifiedFindings ?? []).map((item) => `- ${item}`).join("\n")}\n\n` : ""}${review ? table(["发现", "类别", "等级", "说明", "证据一", "证据二", "修订建议", "处理", "理由"], review.semantic.findings.map((item) => [item.id, item.category, item.severity, item.message, `${item.leftRef}: ${item.leftEvidence}`, `${item.rightRef}: ${item.rightEvidence}`, item.recommendation, item.disposition, item.resolution])) : "旧版本尚未执行语义审计。"}`);
  add("review/RISK-VALIDATION.md", `# 技术风险验证记录\n\n状态由评审人记录；已验证项须附实际证据，接受风险须记录理由，自动生成不会标为验证成功。\n\n${review ? table(["风险", "内容", "方法", "通过条件", "所需资料", "失败替代", "状态", "证据或接受理由"], review.riskValidations.map((item) => [item.id, item.risk, item.method, item.passCriteria, item.requiredInputs, item.fallback, item.status, item.evidence])) : project.tech.risks.map((risk, index) => `${index + 1}. ${risk}（尚未验证）`).join("\n")}`);
  add("review/REVIEW-RECORD.json", json({ baseline: review?.revision ?? null, businessReview: review?.approvals.business ?? false, technicalReview: review?.approvals.technical ?? false, reviewer: review?.approvals.reviewer ?? "", note: review?.approvals.note ?? "", confirmedAt: review?.approvals.confirmedAt ?? "", blockers: review ? projectDeliveryBlockers(project) : ["旧版本尚未完成专业交付评审"], semanticAudit: review?.semantic ?? null, evidenceSource: "当前用户在本机记录的评审结论，未验证外部签名或测试执行" }));
  add("engineering/DATA-DICTIONARY.md", `# 数据字典\n\n${project.engineering.dataEntities.map((entity) => `## ${entity.name}\n\n用途：${entity.purpose}\n\n主键：${entity.primaryKey}\n\n${table(["字段", "类型", "必填", "含义", "来源"], entity.fields.map((field) => [field.name, field.type, field.required ? "是" : "否", field.description, field.source]))}\n\n关系：${entity.relationships.join("；")}\n\n约束：${entity.constraints.join("；")}\n\n索引：${entity.indexes.join("；")}\n\n生命周期：${entity.lifecycle.join("；")}\n\n保留：${entity.retention}`).join("\n\n")}`);
  add("engineering/STATE-TRANSITIONS.json", json(project.engineering.stateModels));
  add("engineering/ACCEPTANCE-CASES.csv", '\ufeff' + csv([["用例ID", "标题", "类型", "优先级", "前置条件", "步骤", "预期结果", "证据", "需求", "功能", "接口", "任务"], ...project.engineering.testing.cases.map((test) => { const links = project.engineering.traceability.filter((row) => row.testIds.includes(test.id)); return [test.id, test.title, test.type, test.priority, test.preconditions.join("\n"), test.steps.join("\n"), test.expected, test.expectedEvidence, [...new Set(links.map((row) => row.requirementId))].join(", "), [...new Set(links.map((row) => row.featureId))].join(", "), [...new Set(links.map((row) => row.apiId))].join(", "), [...new Set(links.map((row) => row.taskId))].join(", ")]; })]));
  add("engineering/IMPLEMENTATION-HANDOFF.md", `# 实施任务接手清单\n\n估时与责任角色为方案建议，不是已经确认的负责人或排期承诺。任务范围由引用的功能与接口定义；范围外事项沿用需求基线。\n\n${project.engineering.tasks.map((task) => { const links = project.engineering.traceability.filter((row) => row.taskId === task.id); return `## ${task.id} · ${task.title}\n\n优先级：${task.priority}；建议角色：${task.assigneeRole}；建议估时：${task.estimate}\n\n改动与边界：${task.description}\n\n前置任务：${task.dependsOn.join(", ") || "无显式前置任务"}\n\n需求：${[...new Set(links.map((row) => row.requirementId))].join(", ")}\n\n功能：${[...new Set(links.map((row) => row.featureId))].join(", ")}\n\n接口与实体：${[...new Set(links.map((row) => `${row.apiId} / ${row.entityName}`))].join("；")}\n\n测试：${[...new Set(links.flatMap((row) => row.testIds))].join(", ")}\n\n交付物：${task.deliverable}\n\n验收：\n${task.acceptance.map((value) => `- ${value}`).join("\n")}\n\n完成定义：\n${task.definitionOfDone.map((value) => `- ${value}`).join("\n")}`; }).join("\n\n")}`);
  const flow = `flowchart TD\n${project.flow.map((step, index) => `  F${index}["${label(step.title)}"]`).join("\n")}\n${project.flow.slice(1).map((_, index) => `  F${index} --> F${index + 1}`).join("\n")}`;
  add("diagrams/CORE-FLOW.md", `# 主流程草图\n\n顺序沿用模型流程列表；异常分支和前置条件请结合流程规格评审，图不表示已实现系统。\n\n\`\`\`mermaid\n${flow}\n\`\`\``);
  add("diagrams/STATE-MODELS.md", `# 状态转换图\n\n${project.engineering.stateModels.map((model) => { const ids = new Map(model.states.map((state, index) => [state, `S${index}`])); return `## ${model.id} · ${model.name}\n\n\`\`\`mermaid\nflowchart LR\n${model.states.map((state) => `  ${ids.get(state)}["${label(state)}${state === model.initialState ? "（初始）" : ""}${model.terminalStates.includes(state) ? "（终态）" : ""}"]`).join("\n")}\n${model.transitions.map((transition) => `  ${ids.get(transition.from)} -->|"${label(transition.event)}"| ${ids.get(transition.to)}`).join("\n")}\n\`\`\`\n\n守卫和副作用详见 STATE-TRANSITIONS.json。`; }).join("\n\n")}`);
  add("DELIVERY-OVERVIEW.md", `# ${project.title} · 交付总览\n\n${project.oneLiner}\n\n交付状态：${review?.approvals.confirmedAt ? "当前用户已记录业务与技术评审，形成当前版本基线" : "自动结构检查与人工评审状态请分别查看；尚未形成已确认基线"}。\n\n## 目标与边界\n\n目标：${project.decomposition.goal}\n\n范围外：\n${project.decomposition.outOfScope.map((value) => `- ${value}`).join("\n")}\n\n## 核心用户与 MVP\n\n${project.users.map((user) => `- ${user.name}：${user.description}`).join("\n")}\n\n${project.features.map((feature) => `- ${feature.id} · ${feature.priority} · ${feature.title}`).join("\n")}\n\n## 接手阅读顺序\n\n1. 阅读 review/REQUIREMENT-DECISIONS.md 与 BUSINESS-RULES.md。\n2. 查看 diagrams/CORE-FLOW.md 和系统、接口、数据设计。\n3. 查看 review/SEMANTIC-AUDIT.md 与 RISK-VALIDATION.md，确认未解决事项。\n4. 使用 contracts/openapi.json 和 schemas.json 联调；运行 python3 contracts/validate-delivery.py 检查附件。\n5. 按 IMPLEMENTATION-HANDOFF.md 的依赖领取任务，用 ACCEPTANCE-CASES.csv 组织验收。\n6. 在 REVIEW-RECORD.json 核对版本和评审记录；自动检查不代替实际测试和团队批准。\n\n## 架构决策\n\n${project.engineering.architectureDecisions.map((decision) => `- ${decision.id} · ${decision.title}：${decision.decision}（${decision.status}）`).join("\n")}\n\n## 未解决事项\n\n${review ? projectDeliveryBlockers(project).map((value) => `- ${value}`).join("\n") || "当前记录没有未处理的交付门槛；已接受假设和风险仍需按记录跟踪。" : "旧版本须补齐需求决策、语义审计与风险评审。"}`);
  add("contracts/validate-delivery.py", verifierScript);
  add("MANIFEST.json", json({ format: "fde-engineering-delivery", version: 1, baseline: review?.revision ?? project.provenance?.generatedAt ?? null, files: files.map((file) => file.path), apiCount: project.engineering.apiContracts.length, entityCount: project.engineering.dataEntities.length, testCount: project.engineering.testing.cases.length, taskCount: project.engineering.tasks.length }));
  return files;
}
const verifierScript = `#!/usr/bin/env python3
"""Validate generated contract syntax and examples; no network or third-party dependencies."""
import json
import pathlib
import sys
root = pathlib.Path(__file__).resolve().parent
api = json.loads((root / 'openapi.json').read_text(encoding='utf-8'))
schemas = json.loads((root / 'schemas.json').read_text(encoding='utf-8'))
report = json.loads((root / 'VALIDATION-REPORT.json').read_text(encoding='utf-8'))
errors = []
def check(schema, value, path):
    types = schema.get('type', [])
    types = [types] if isinstance(types, str) else types
    tests = {'object': lambda x: isinstance(x, dict), 'array': lambda x: isinstance(x, list), 'string': lambda x: isinstance(x, str), 'number': lambda x: type(x) in (int, float), 'integer': lambda x: type(x) is int, 'boolean': lambda x: type(x) is bool, 'null': lambda x: x is None}
    if types and not any(tests[t](value) for t in types):
        errors.append(path + ': incorrect type'); return
    if isinstance(value, dict):
        for key in schema.get('required', []):
            if key not in value: errors.append(path + '.' + key + ': missing required field')
        for key, sub in schema.get('properties', {}).items():
            if key in value: check(sub, value[key], path + '.' + key)
    if isinstance(value, list) and 'items' in schema:
        for index, item in enumerate(value): check(schema['items'], item, path + '[' + str(index) + ']')
if api.get('openapi') != '3.1.0': errors.append('unsupported OpenAPI version')
if schemas.get('$schema') != 'https://json-schema.org/draft/2020-12/schema': errors.append('unexpected schema dialect')
seen = set()
for path, methods in api['paths'].items():
    for method, operation in methods.items():
        if not path.startswith('/') or method not in ('get','put','post','delete','options','head','patch','trace'): errors.append('invalid route: ' + path)
        ident = operation['operationId']
        if ident in seen: errors.append('duplicate operationId: ' + ident)
        seen.add(ident)
        bodies = [operation.get('requestBody', {})] + list(operation['responses'].values())
        for body in bodies:
            for media in body.get('content', {}).values():
                if 'example' in media: check(media['schema'], media['example'], ident)
errors.extend(item['path'] + ': ' + item['message'] for item in report['issues'] if item['severity'] == 'blocker')
for error in errors: print(error, file=sys.stderr)
print('Generated contract checks: ' + ('FAILED' if errors else 'PASSED'))
print('Scope: declared types, required fields, examples and routes; not live API testing or full standard certification.')
sys.exit(1 if errors else 0)
`;
