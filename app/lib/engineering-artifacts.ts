import type { Project, EngineeringApiField } from "./project-types";
export type ArtifactIssue = { path: string; severity: "blocker" | "warning"; message: string };
type Schema = { type?: string | string[]; items?: Schema; properties?: Record<string, Schema>; required?: string[]; description?: string; format?: string; [key: string]: unknown };
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
export function fieldSchema(type: string, description: string): Schema {
  const normalized = type.toLowerCase().trim();
  const nullable = /\bnull\b|nullable|可空/.test(normalized);
  const base = normalized.replace(/\|\s*null\b|nullable|可空/g, "").trim();
  let schema: Schema;
  if (/\[\]$/.test(base)) schema = { type: "array", items: fieldSchema(base.slice(0, -2), "") };
  else if (/^array(?:<(.+)>)?$/.test(base)) schema = { type: "array", items: fieldSchema(base.match(/^array<(.+)>$/)?.[1] ?? "unknown", "") };
  else if (/^(string|text|varchar(?:\(\d+\))?|uuid|date|datetime|timestamp)$/.test(base)) schema = { type: "string", ...(/uuid/.test(base) ? { format: "uuid" } : /^(datetime|timestamp)$/.test(base) ? { format: "date-time" } : base === "date" ? { format: "date" } : {}) };
  else if (/^(int|integer|int32|int64|bigint)$/.test(base)) schema = { type: "integer" };
  else if (/^(number|float|double|decimal(?:\([\d, ]+\))?)$/.test(base)) schema = { type: "number" };
  else if (/^(bool|boolean)$/.test(base)) schema = { type: "boolean" };
  else if (/^(object|json|jsonb|record|map)$/.test(base)) schema = { type: "object" };
  else schema = { "x-unresolved-type": type };
  if (nullable && typeof schema.type === "string") schema.type = [schema.type, "null"];
  return { ...schema, ...(description ? { description } : {}) };
}
function objectSchema(fields: readonly EngineeringApiField[]): Schema {
  return { type: "object", properties: Object.fromEntries(fields.map((field) => [field.name, fieldSchema(field.type, field.description)])), required: fields.filter((field) => field.required).map((field) => field.name), additionalProperties: true };
}
export function validateExample(schema: Schema, value: unknown, path = "$", issues: ArtifactIssue[] = []): ArtifactIssue[] {
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  const matches = (type: string) => type === "null" ? value === null : type === "object" ? isObject(value) : type === "array" ? Array.isArray(value) : type === "integer" ? typeof value === "number" && Number.isInteger(value) : type === "number" ? typeof value === "number" && Number.isFinite(value) : typeof value === type;
  if (types.length && !types.some(matches)) { issues.push({ path, severity: "blocker", message: `示例值与声明类型 ${types.join(" | ")} 不一致` }); return issues; }
  if (isObject(value) && schema.properties) {
    for (const field of schema.required ?? []) if (!Object.hasOwn(value, field)) issues.push({ path: `${path}.${field}`, severity: "blocker", message: "示例缺少必填字段" });
    for (const [field, child] of Object.entries(schema.properties)) if (Object.hasOwn(value, field)) validateExample(child, value[field], `${path}.${field}`, issues);
    for (const field of Object.keys(value)) if (!Object.hasOwn(schema.properties, field)) issues.push({ path: `${path}.${field}`, severity: "warning", message: "示例字段没有对应的字段契约，请技术评审确认" });
  }
  if (Array.isArray(value) && schema.items) value.forEach((item, index) => validateExample(schema.items!, item, `${path}[${index}]`, issues));
  return issues;
}
function parseExample(raw: string, path: string, issues: ArtifactIssue[]) {
  try { return JSON.parse(raw); } catch { issues.push({ path, severity: "blocker", message: "接口示例不是合法 JSON" }); return undefined; }
}
export function createEngineeringArtifacts(project: Project) {
  const issues: ArtifactIssue[] = [];
  const schemas: Record<string, Schema> = Object.create(null);
  const paths: Record<string, Record<string, unknown>> = Object.create(null);
  const methods = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
  for (const api of project.engineering.apiContracts) {
    const method = api.method.toLowerCase();
    const path = api.path.replace(/:([A-Za-z_][\w]*)/g, "{$1}");
    if (!methods.includes(method) || !path.startsWith("/")) { issues.push({ path: api.id, severity: "blocker", message: "接口方法或路径不符合 HTTP 路由约定" }); continue; }
    const shape = path.replace(/\{[^}]+\}/g, "{}");
    if (project.engineering.apiContracts.filter((item) => item.method.toLowerCase() === method && item.path.replace(/:([A-Za-z_][\w]*)/g, "{$1}").replace(/\{[^}]+\}/g, "{}") === shape).length > 1) issues.push({ path: api.id, severity: "blocker", message: "相同方法存在重复或仅参数名不同的路由" });
    const request = objectSchema(api.request.fields);
    const response = objectSchema(api.response.fields);
    for (const [side, fields] of [["request", api.request.fields], ["response", api.response.fields]] as const) {
      if (new Set(fields.map((field) => field.name)).size !== fields.length) issues.push({ path: `${api.id}.${side}`, severity: "blocker", message: "字段名称重复" });
      fields.forEach((field) => { if (JSON.stringify(fieldSchema(field.type, field.description)).includes("x-unresolved-type")) issues.push({ path: `${api.id}.${side}.${field.name}`, severity: "warning", message: `类型 ${field.type} 尚未明确为可验证类型，已保留原始描述` }); });
    }
    const requestExample = parseExample(api.requestExample, `${api.id}.requestExample`, issues);
    const responseExample = parseExample(api.responseExample, `${api.id}.responseExample`, issues);
    if (requestExample !== undefined) validateExample(request, requestExample, `${api.id}.requestExample`, issues);
    if (responseExample !== undefined) validateExample(response, responseExample, `${api.id}.responseExample`, issues);
    const key = api.id.replace(/[^A-Za-z0-9._-]/g, "_");
    if (Object.hasOwn(schemas, `${key}.request`)) issues.push({ path: api.id, severity: "blocker", message: "接口 ID 生成的 Schema 名称重复" });
    schemas[`${key}.request`] = request; schemas[`${key}.response`] = response;
    const parameters = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => {
      const field = api.request.fields.find((item) => item.name === match[1]);
      if (!field) issues.push({ path: `${api.id}.${match[1]}`, severity: "warning", message: "路径参数未在请求字段中声明；附件使用字符串占位，需要评审" });
      return { name: match[1], in: "path", required: true, schema: field ? fieldSchema(field.type, field.description) : { type: "string", "x-inferred": true } };
    });
    const query = method === "get" || method === "head";
    if (query) for (const field of api.request.fields.filter((field) => !parameters.some((parameter) => parameter.name === field.name))) parameters.push({ name: field.name, in: "query", required: field.required, schema: fieldSchema(field.type, field.description) });
    const bodyFields = api.request.fields.filter((field) => !parameters.some((parameter) => parameter.name === field.name));
    const rawStatus = api.response.successStatus.trim();
    const status = rawStatus.match(/^(2\d{2})(?:\s+[^\r\n]+)?$/)?.[1] ?? rawStatus;
    if (!/^2\d{2}$/.test(status)) issues.push({ path: `${api.id}.response.successStatus`, severity: "blocker", message: "成功状态码必须是明确的三位 2xx HTTP 状态码" });
    const content: Record<string, unknown> = { schema: response, ...(responseExample !== undefined ? { example: responseExample } : {}) };
    const operation = { operationId: api.id, summary: api.purpose, description: `鉴权：${api.auth}\n幂等：${api.idempotency}\n超时：${api.timeout}\n重试：${api.retryPolicy}\n限流：${api.rateLimit}\n副作用：${api.sideEffects}`, parameters, ...(!query && bodyFields.length ? { requestBody: { required: bodyFields.some((field) => field.required), content: { [api.request.contentType]: { schema: objectSchema(bodyFields), ...(isObject(requestExample) ? { example: Object.fromEntries(bodyFields.filter((field) => Object.hasOwn(requestExample, field.name)).map((field) => [field.name, requestExample[field.name]])) } : {}) } } } } : {}), responses: { [status]: { description: "契约定义的成功响应", content: { [api.response.contentType]: content } }, ...(api.errors.length ? { default: { description: api.errors.map((error) => `${error.code}：${error.when}；${error.response}`).join("\n"), "x-error-contracts": api.errors } } : {}) }, "x-auth-policy": api.auth, "x-contract-id": api.id };
    paths[path] ??= Object.create(null); paths[path][method] = operation;
  }
  for (const entity of project.engineering.dataEntities) {
    if (!entity.fields.some((field) => field.name === entity.primaryKey)) issues.push({ path: `ENTITY:${entity.name}`, severity: "blocker", message: "主键没有对应的数据字段" });
    else if (!entity.fields.find((field) => field.name === entity.primaryKey)?.required) issues.push({ path: `ENTITY:${entity.name}`, severity: "blocker", message: "主键字段必须声明为必填" });
    entity.fields.forEach((field) => { if (JSON.stringify(fieldSchema(field.type, field.description)).includes("x-unresolved-type")) issues.push({ path: `ENTITY:${entity.name}.${field.name}`, severity: "warning", message: `类型 ${field.type} 尚未明确为可验证类型，已保留原始描述` }); });
    if (new Set(entity.fields.map((field) => field.name)).size !== entity.fields.length) issues.push({ path: `ENTITY:${entity.name}`, severity: "blocker", message: "数据字段重复" });
    const key = `Entity.${entity.name.replace(/[^A-Za-z0-9._-]/g, "_")}`;
    if (Object.hasOwn(schemas, key)) issues.push({ path: `ENTITY:${entity.name}`, severity: "blocker", message: "实体 Schema 名称重复" });
    schemas[key] = { type: "object", description: entity.purpose, properties: Object.fromEntries(entity.fields.map((field) => [field.name, fieldSchema(field.type, `${field.description}；来源：${field.source}`)])), required: entity.fields.filter((field) => field.required).map((field) => field.name), "x-primary-key": entity.primaryKey, "x-relationships": entity.relationships, "x-constraints": entity.constraints, "x-retention": entity.retention };
  }
  return { openapi: { openapi: "3.1.0", info: { title: project.title, version: "0.1.0", description: "开发前接口基线；鉴权原文见 x-auth-policy，实际服务地址与安全机制需技术评审确认。" }, paths, components: { schemas } }, schemas: { $schema: "https://json-schema.org/draft/2020-12/schema", $defs: schemas }, issues };
}
