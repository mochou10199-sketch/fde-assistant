export const engineeringContract = {
  system: {
    frontendCount: 4,
    backendCount: 4,
    apiCount: 3,
    apiFieldCount: 3,
    apiErrorCount: 3,
    entityCount: 3,
    entityFieldCount: 4,
    entityIndexCount: 2,
    entityRelationshipCount: 1,
    entityConstraintCount: 2,
    entityLifecycleCount: 3,
    stateModelCount: 1,
    stateCount: 4,
    stateTransitionCount: 4,
    nonFunctionalRequirementCount: 5,
  },
  quality: {
    aiPlanCount: 5,
    securityCount: 6,
    testingLevelCount: 4,
    testingEntryCount: 4,
    testingExitCount: 4,
    testingCaseCount: 8,
    testingEvaluationCount: 5,
  },
  operations: {
    environmentCount: 3,
    configurationCount: 4,
    pipelineCount: 4,
    observabilityCount: 4,
    rollbackCount: 3,
    backupCount: 2,
    incidentCount: 3,
    taskCount: 10,
    taskAcceptanceCount: 3,
    taskDoneCount: 3,
    traceCount: 8,
  },
} as const;

const placeholderPattern = /^(待确认|建议|未知|无|实现说明|交付物|任务标题|内容|说明|数据|字段|属性|信息|todo|tbd|unknown|none)$/i;
const placeholderPhrasePattern = /^(建议示例|请填写|待补充|待完善|占位文本|placeholder|fill in|to be confirmed)/i;
const purposePattern = /保存|记录|管理|关联|支持|承载|表示|描述|存储|追踪|维护|用于|负责|提供|persist|store|record|manage|track|represent|support/i;
const retentionPattern = /保留|删除|归档|备份|期限|脱敏|加密|恢复|清理|销毁|留存|待确认|retain|delete|archive|backup|recover|purge/i;
const moduleResponsibilityPattern = /负责|处理|管理|提供|协调|编排|校验|隔离|持久化|展示|承载|调用|接收|读取|返回|转换|生成|同步|调度|responsib|handle|manage|provide|orchestrat|validat|isolate|persist|render|call|receive|read|return|transform|generate|sync|dispatch/i;
const failureHandlingPattern = /失败|异常|错误|问题|中断|恢复|重试|超时|降级|兜底|回滚|回退|接管|保护|不可用|阻断|告警|failure|error|issue|interrupt|recover|retry|timeout|fallback|rollback|handover|protect|unavailable|alert/i;
const testStrategyPattern = /测试|验证|断言|用例|覆盖|检查|回归|test|verify|assert|case|coverage|check|regression/i;
const apiPurposePattern = /创建|查询|读取|获取|更新|修改|删除|生成|提交|推进|返回|管理|校验|create|get|read|query|update|modify|delete|generate|submit|manage|return|validate/i;
const idempotencyPattern = /幂等|重复|去重|请求键|唯一键|相同请求|idempot|duplicate|dedup|request.?key|unique.?key/i;
const timeoutPattern = /超时|时限|截止|秒|分钟|deadline|timeout|second|min(ute)?/i;
const retryPattern = /重试|退避|次数|网络|限流|失败|retry|backoff|attempt|network|rate.?limit|failure/i;
const rateLimitPattern = /限流|并发|频率|速率|配额|429|rate.?limit|concurr|frequency|quota/i;
const sideEffectPattern = /写入|创建|修改|发送|触发|持久化|审计|副作用|数据库|通知|write|create|update|emit|persist|audit|side.?effect|database|notify/i;
const authPattern = /认证|授权|权限|会话|租户|用户|令牌|密钥|登录|auth|authoriz|permission|session|tenant|user|token|key/i;
const examplePattern = /示例|请求|响应|字段|状态|project|request|response|status|example|payload|json|id/i;
const errorDetailPattern = /返回|错误|失败|超时|状态|字段|提示|重试|error|fail|timeout|response|status|field|retry/i;
const errorTriggerPattern = /当|如果|缺少|为空|无效|不符合|不合法|格式|类型|冲突|超时|限流|未认证|无权限|权限不足|重复|不存在|超过|失败|异常|不可用|拒绝|过期|错误|when|if|missing|invalid|malformed|conflict|timeout|rate.?limit|unauthori[sz]ed|forbidden|duplicate|not.?found|exceed|failure|error|unavailable|expired/i;
const directErrorTriggerPattern = /缺少|为空|无效|不符合|不合法|格式错误|类型错误|冲突|超时|限流|未认证|无权限|权限不足|重复|不存在|超过|失败|异常|不可用|拒绝|过期|missing|invalid|malformed|conflict|timeout|rate.?limit|unauthori[sz]ed|forbidden|duplicate|not.?found|exceed|failure|unavailable|expired/i;
const errorConditionPattern = /当|如果|发生|检测到|情况下|时触发|时无法|无法|when|if|occurs|detected|unable|cannot/i;
const nfrCategoryPattern = /[\p{L}\p{N}]/u;

const lifecyclePatterns = {
  creation: /创建|初始化|新增|写入|生成|登记|录入|草稿|create|initiali[sz]e|insert|draft/i,
  active: /更新|修改|流转|提交|处理|使用|版本|同步|发布|运行|变更|update|modify|process|submit|version|publish|active/i,
  terminal: /归档|删除|过期|失效|清理|保留|终止|关闭|审计|销毁|archive|delete|expire|purge|close|terminate|retire/i,
} as const;

function normalizeText(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

export function isMeaningfulEngineeringText(value: unknown, minimumLength = 2) {
  const normalized = normalizeText(value);
  return normalized.length >= minimumLength && !placeholderPattern.test(normalized) && !placeholderPhrasePattern.test(normalized);
}

export function hasEntityPurpose(value: unknown) {
  const normalized = normalizeText(value);
  return isMeaningfulEngineeringText(normalized, 8) && purposePattern.test(normalized);
}

export function hasRetentionPolicy(value: unknown) {
  const normalized = normalizeText(value);
  return isMeaningfulEngineeringText(normalized, 8) && retentionPattern.test(normalized);
}

function hasSemanticText(value: unknown, minimumLength: number, pattern: RegExp) {
  const normalized = normalizeText(value);
  return isMeaningfulEngineeringText(normalized, minimumLength) && pattern.test(normalized);
}

export function hasModuleResponsibility(value: unknown) {
  return hasSemanticText(value, 8, moduleResponsibilityPattern);
}

export function hasFailureHandling(value: unknown) {
  return hasSemanticText(value, 8, failureHandlingPattern);
}

export function hasTestStrategy(value: unknown) {
  return hasSemanticText(value, 8, testStrategyPattern);
}

export function hasApiPurpose(value: unknown) {
  return hasSemanticText(value, 6, apiPurposePattern);
}

export function hasIdempotencyPolicy(value: unknown) {
  return hasSemanticText(value, 6, idempotencyPattern);
}

export function hasTimeoutPolicy(value: unknown) {
  return hasSemanticText(value, 4, timeoutPattern);
}

export function hasRetryPolicy(value: unknown) {
  return hasSemanticText(value, 4, retryPattern);
}

export function hasRateLimitPolicy(value: unknown) {
  return hasSemanticText(value, 4, rateLimitPattern);
}

export function hasSideEffectsDescription(value: unknown) {
  return hasSemanticText(value, 8, sideEffectPattern);
}

export function hasAuthPolicy(value: unknown) {
  return hasSemanticText(value, 4, authPattern);
}

function parseExampleJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const normalized = value.trim();
  const fenced = normalized.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1]?.trim();
  for (const source of [fenced, normalized].filter((item): item is string => Boolean(item))) {
    try {
      return JSON.parse(source);
    } catch {
      // A field-value example is valid even when it is not JSON.
    }
  }
  return value;
}

function collectExampleKeys(value: unknown, keys = new Set<string>(), seen = new Set<object>()) {
  if (!value || typeof value !== "object" || seen.has(value)) return keys;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item) => collectExampleKeys(item, keys, seen));
    return keys;
  }
  Object.entries(value).forEach(([key, item]) => {
    keys.add(key.trim().toLowerCase());
    collectExampleKeys(item, keys, seen);
  });
  return keys;
}

function exampleFieldNames(value: unknown) {
  const parsed = parseExampleJson(value);
  return collectExampleKeys(parsed);
}

function hasDeclaredFieldReference(value: string, fieldNames: readonly string[]) {
  return fieldNames.some((field) => {
    const normalizedField = normalizeText(field).toLowerCase();
    if (!normalizedField) return false;
    const escaped = normalizedField.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, "i").test(value);
  });
}

function hasKeyValuePair(value: string) {
  return /(?:^|[;，,\n])\s*["']?[a-zA-Z_][\w.-]*["']?\s*[:=]/.test(value)
    || /(?:^|[;，,\n])\s*[^\s;，,：:]{2,}\s*[：:＝=]/.test(value);
}

export function normalizeApiExample(value: unknown) {
  const parsed = parseExampleJson(value);
  if (parsed && typeof parsed === "object") {
    try {
      return JSON.stringify(parsed);
    } catch {
      return "";
    }
  }
  return normalizeText(value);
}

export function hasApiExample(value: unknown, fieldNames: readonly string[] = []) {
  const normalized = normalizeApiExample(value);
  if (!isMeaningfulEngineeringText(normalized, 4)) return false;

  const keys = exampleFieldNames(value);
  const declaredFields = fieldNames.map((field) => normalizeText(field).toLowerCase()).filter(Boolean);
  if (keys.size > 0) return declaredFields.length === 0 || declaredFields.some((field) => keys.has(field));

  if (declaredFields.length > 0) return hasDeclaredFieldReference(normalized, declaredFields);
  if (hasKeyValuePair(normalized)) return true;
  return examplePattern.test(normalized);
}

function exampleEntries(value: unknown, entries: Array<[string, unknown]> = [], seen = new Set<object>()) {
  if (!value || typeof value !== "object" || seen.has(value)) return entries;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item) => exampleEntries(item, entries, seen));
    return entries;
  }
  Object.entries(value).forEach(([key, item]) => {
    entries.push([key.trim().toLowerCase(), item]);
    exampleEntries(item, entries, seen);
  });
  return entries;
}

function exampleTypeMatches(value: unknown, declaredType: string) {
  const type = declaredType.toLowerCase();
  const matches: Array<(candidate: unknown) => boolean> = [];
  if (/array|list|\[\]/.test(type)) matches.push((candidate) => Array.isArray(candidate));
  if (/bool/.test(type)) matches.push((candidate) => typeof candidate === "boolean");
  if (/int|number|float|decimal/.test(type)) matches.push((candidate) => typeof candidate === "number" && Number.isFinite(candidate));
  if (/object|json|map|record|结构|对象/.test(type)) matches.push((candidate) => Boolean(candidate) && typeof candidate === "object");
  if (/string|text|enum|id|date|url|uuid/.test(type)) matches.push((candidate) => typeof candidate === "string");
  if (matches.length > 0) return matches.some((matcher) => matcher(value));
  return true;
}

/**
 * Stronger than hasApiExample: every required declared field must be present,
 * and fields with an unambiguous primitive type must match the example value.
 */
export function hasApiExampleSchema(value: unknown, fields: readonly { name: string; type: string; required: boolean }[]) {
  const parsed = parseExampleJson(value);
  if (!parsed || typeof parsed !== "object") return false;
  const entries = exampleEntries(parsed);
  const byName = new Map(entries);
  return fields.every((field) => {
    const name = normalizeText(field.name).toLowerCase();
    if (!name) return false;
    const present = byName.has(name);
    if (field.required && !present) return false;
    return !present || exampleTypeMatches(byName.get(name), field.type);
  });
}

export function hasErrorDetail(value: unknown) {
  return hasSemanticText(value, 4, errorDetailPattern);
}

export function hasErrorTrigger(value: unknown) {
  const normalized = normalizeText(value);
  return isMeaningfulEngineeringText(normalized, 4)
    && errorTriggerPattern.test(normalized)
    && (directErrorTriggerPattern.test(normalized) || errorConditionPattern.test(normalized));
}

export function hasNfrCategory(value: unknown) {
  const normalized = normalizeText(value);
  return isMeaningfulEngineeringText(normalized, 2)
    && normalized.length <= 24
    && nfrCategoryPattern.test(normalized)
    && !/[，。；：,:;.!?！？]/.test(normalized);
}

export function hasFieldDescription(value: unknown) {
  return isMeaningfulEngineeringText(value, 2);
}

export type EntityLifecyclePhase = keyof typeof lifecyclePatterns;

export function missingEntityLifecyclePhases(value: unknown): EntityLifecyclePhase[] {
  if (!Array.isArray(value)) return Object.keys(lifecyclePatterns) as EntityLifecyclePhase[];
  const steps = value.map(normalizeText).filter((item) => isMeaningfulEngineeringText(item));
  return (Object.entries(lifecyclePatterns) as [EntityLifecyclePhase, RegExp][])
    .filter(([, pattern]) => !steps.some((step) => pattern.test(step)))
    .map(([phase]) => phase);
}

export function hasEntityLifecycleCoverage(value: unknown) {
  if (!Array.isArray(value)) return false;
  const steps = value.map(normalizeText).filter(Boolean);
  return steps.length >= engineeringContract.system.entityLifecycleCount
    && new Set(steps).size === steps.length
    && steps.every((step) => isMeaningfulEngineeringText(step))
    && missingEntityLifecyclePhases(steps).length === 0;
}
