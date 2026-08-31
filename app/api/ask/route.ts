import { callLanguageModel, getLlmErrorMessage, resolveLlmConfig, type LlmConfigInput } from "../../lib/llm";
import { authenticationFailure, crossOriginFailure, isHostedProductionRequest, isJsonObject, isLocalRequest, jsonResponse, MAX_ASK_BODY_BYTES, rateLimitFailure, readJsonBody } from "../../lib/request-security";

type AskBody = LlmConfigInput & {
  question?: unknown;
  testOnly?: unknown;
};

export async function POST(request: Request) {
  const originError = crossOriginFailure(request);
  if (originError) return originError;
  const authError = authenticationFailure(request);
  if (authError) return authError;
  const rateError = await rateLimitFailure(request, "ask", 30);
  if (rateError) return rateError;
  const parsed = await readJsonBody<unknown>(request, MAX_ASK_BODY_BYTES);
  if ("response" in parsed) return parsed.response;
  if (!isJsonObject(parsed.body)) {
    return jsonResponse({ error: "请求体必须是 JSON 对象。" }, { status: 400 });
  }
  const body = parsed.body as AskBody;
  const question = typeof body.question === "string" ? body.question.trim() : "";
  const testOnly = body.testOnly === true;

  if (!question || question.length > 500) {
    return jsonResponse({ error: "请输入不超过 500 个字符的项目问题。" }, { status: 400 });
  }

  const result = {
    kind: "no_data" as const,
    title: "暂无真实项目资料",
    summary: "当前没有接入可验证的项目资料源，系统不会展示项目状态、负责人或进度等虚构内容。",
    projects: [],
    sources: [],
  };

  if (!testOnly) {
    return jsonResponse({
      result,
      assistantText: "当前未接入真实项目资料，无法回答项目事实。请先连接或上传项目数据源。",
      mode: "local",
      error: "未接入真实项目资料源。",
    });
  }

  let config;
  try {
    const localRequest = isLocalRequest(request);
    const hasBrowserCredential = typeof body.apiKey === "string" && body.apiKey.trim().length > 0;
    config = resolveLlmConfig(body, { allowBrowserCredentials: localRequest || hasBrowserCredential, enforceProductionPolicy: isHostedProductionRequest(request) });
  } catch (error) {
    return jsonResponse({
      result,
      assistantText: result.summary,
      mode: "fallback",
      error: getLlmErrorMessage(error),
    }, { status: 400 });
  }

  if (!config.apiKey && !config.canCallWithoutKey) {
    const hostedRequest = isHostedProductionRequest(request);
    return jsonResponse({
      result,
      assistantText: result.summary,
      mode: hostedRequest ? "fallback" : "local",
      model: config.model,
      provider: config.provider,
      error: hostedRequest ? "当前请求没有可用的 API Key，请在页面填写当前用户的 API Key。" : "未配置 API Key，未调用远程模型。",
    });
  }

  try {
    const prompt = "这是 FDE助手的大模型连接测试。请只回复一个合法 JSON 对象，例如 {\"status\":\"ok\",\"message\":\"连接测试成功\"}，不要输出 Markdown 或其他文字。";
    const completion = await callLanguageModel(config, prompt, { testOnly, signal: request.signal });

    return jsonResponse({
      result,
      assistantText: completion.text,
      mode: "model",
      model: completion.model,
      provider: completion.provider,
    });
  } catch (error) {
    return jsonResponse({
      result,
      assistantText: result.summary,
      mode: "fallback",
      model: config.model,
      provider: config.provider,
      error: getLlmErrorMessage(error),
    });
  }
}
