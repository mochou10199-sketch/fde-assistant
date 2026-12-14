import { isProductionRuntime } from "./request-security";

export type LlmMode = "model" | "local" | "fallback";
export type LlmProtocol = "responses" | "chat" | "anthropic";

export type LlmConfigInput = {
  model?: unknown;
  provider?: unknown;
  baseUrl?: unknown;
  apiKey?: unknown;
};

export type LlmCallMetric = { durationMs: number; success: boolean; inputTokens?: number; outputTokens?: number };

export type ResolvedLlmConfig = {
  model: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  endpoint: string;
  protocol: LlmProtocol;
  canCallWithoutKey: boolean;
  credentialSource: "browser" | "server" | "none";
  signal?: AbortSignal;
  deadlineAt?: number;
  onCall?: (metric: LlmCallMetric) => void;
};

export type LlmCallResult = {
  text: string;
  model: string;
  provider: string;
};

const defaultModel = "gpt-5.6";
const defaultOpenAiResponsesUrl = "https://api.openai.com/v1/responses";
const defaultOpenAiChatUrl = "https://api.openai.com/v1/chat/completions";

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function hasServerLlmCredential() {
  return Boolean(stringValue(process.env.OPENAI_API_KEY));
}

export function getServerLlmSummary() {
  const model = stringValue(process.env.OPENAI_MODEL) || defaultModel;
  const provider = inferProvider(model);
  const configuredBaseUrl = stringValue(process.env.OPENAI_BASE_URL) || (provider === "OpenAI" ? defaultOpenAiResponsesUrl : defaultOpenAiChatUrl);
  const baseUrl = publicLlmBaseUrl(configuredBaseUrl);
  return { model, provider, baseUrl };
}

function publicLlmBaseUrl(rawBaseUrl: string) {
  try {
    const endpoint = new URL(rawBaseUrl);
    if (!/^https?:$/.test(endpoint.protocol)) return "";
    // The server summary is sent to the browser. Never expose userinfo,
    // path segments, query parameters or fragments that could contain a
    // provider token; the private endpoint remains server-side.
    return endpoint.origin;
  } catch {
    return "";
  }
}

function inferProvider(model: string) {
  const normalized = model.toLowerCase();
  if (/deepseek/.test(normalized)) return "DeepSeek";
  if (/qwen|通义|dashscope/.test(normalized)) return "通义千问";
  if (/claude|anthropic/.test(normalized)) return "Anthropic";
  if (/gemini|google/.test(normalized)) return "Google Gemini";
  if (/glm|智谱|chatglm/.test(normalized)) return "智谱 AI";
  if (/kimi|moonshot/.test(normalized)) return "月之暗面";
  if (/ollama|llama|mistral/.test(normalized)) return "Ollama 本地模型";
  if (/gpt|openai|^o[1-9]/.test(normalized)) return "OpenAI";
  return "OpenAI 兼容接口";
}

function isLocalHost(hostname: string) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1" || hostname === "host.docker.internal";
}

function allowedLlmHosts() {
  const configured = stringValue(process.env.FDE_ALLOWED_LLM_HOSTS);
  if (configured) return configured.split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
  return [
    "api.openai.com",
    "api.deepseek.com",
    "dashscope.aliyuncs.com",
    "api.anthropic.com",
    "generativelanguage.googleapis.com",
    "open.bigmodel.cn",
    "api.moonshot.cn",
  ];
}

function isAllowedLlmHost(hostname: string) {
  const normalized = hostname.toLowerCase();
  // Do not allow arbitrary subdomains of a provider domain. A compromised or
  // untrusted subdomain must not become a credential exfiltration endpoint.
  return allowedLlmHosts().some((allowed) => normalized === allowed);
}

function buildEndpoint(rawBaseUrl: string, provider: string): { endpoint: URL; protocol: LlmProtocol } {
  let endpoint: URL;
  try {
    endpoint = new URL(rawBaseUrl);
  } catch {
    throw new Error("接口地址不是有效的 URL。");
  }

  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("接口地址不能包含用户名、密码、查询参数或片段。");
  }
  if (!/^https?:$/.test(endpoint.protocol)) {
    throw new Error("接口地址必须使用 HTTP 或 HTTPS。");
  }
  if (endpoint.protocol === "http:" && !isLocalHost(endpoint.hostname)) {
    throw new Error("远程接口必须使用 HTTPS；HTTP 仅允许 localhost 本地模型。");
  }

  const path = endpoint.pathname.replace(/\/+$/, "");
  const normalizedProvider = provider.toLowerCase();
  const isAnthropic = /anthropic|claude/.test(normalizedProvider) || path.endsWith("/messages");
  if (isAnthropic) {
    if (!path || path.endsWith("/v1")) endpoint.pathname = `${path || "/v1"}/messages`;
    return { endpoint, protocol: "anthropic" };
  }

  if (path.endsWith("/responses")) return { endpoint, protocol: "responses" };
  if (!path || path.endsWith("/v1")) {
    endpoint.pathname = `${path || "/v1"}/${normalizedProvider === "openai" ? "responses" : "chat/completions"}`;
  }
  return { endpoint, protocol: "chat" };
}

export function resolveLlmConfig(input: LlmConfigInput = {}, options: { allowBrowserCredentials?: boolean; enforceProductionPolicy?: boolean } = {}): ResolvedLlmConfig {
  const enforceProductionPolicy = options.enforceProductionPolicy ?? isProductionRuntime();
  const allowBrowserCredentials = options.allowBrowserCredentials ?? !enforceProductionPolicy;
  const browserApiKey = stringValue(input.apiKey);
  if (enforceProductionPolicy && !allowBrowserCredentials && browserApiKey) {
    throw new Error("生产环境不接受浏览器传入的 API Key，请改用服务端 OPENAI_API_KEY 配置。");
  }
  if (browserApiKey.length > 4_096) throw new Error("API Key 长度无效，请检查是否粘贴了额外内容。");

  const serverApiKey = stringValue(process.env.OPENAI_API_KEY);
  // When a request uses the server credential, ignore browser-controlled model
  // and endpoint fields. Otherwise any signed-in user could spend the site's
  // key on an expensive model or redirect it to a malicious allowed endpoint.
  const useServerConfiguration = enforceProductionPolicy && !browserApiKey;
  const model = (useServerConfiguration ? stringValue(process.env.OPENAI_MODEL) : stringValue(input.model)) || stringValue(process.env.OPENAI_MODEL) || defaultModel;
  const provider = (useServerConfiguration ? "" : stringValue(input.provider)) || inferProvider(model);
  const apiKey = browserApiKey || serverApiKey;
  const rawBaseUrl = (useServerConfiguration ? stringValue(process.env.OPENAI_BASE_URL) : stringValue(input.baseUrl)) || stringValue(process.env.OPENAI_BASE_URL) || (provider === "OpenAI" ? defaultOpenAiResponsesUrl : defaultOpenAiChatUrl);
  if (model.length > 200 || provider.length > 120 || rawBaseUrl.length > 2_048) throw new Error("模型配置长度无效，请检查模型名称、服务商或接口地址。");
  const { endpoint, protocol } = buildEndpoint(rawBaseUrl, provider);

  if (enforceProductionPolicy && !isAllowedLlmHost(endpoint.hostname)) {
    throw new Error("生产环境模型接口不在允许列表中，请配置 FDE_ALLOWED_LLM_HOSTS 后再使用自定义服务。" );
  }

  return {
    model,
    provider,
    baseUrl: rawBaseUrl,
    apiKey,
    endpoint: endpoint.toString(),
    protocol,
    canCallWithoutKey: isLocalHost(endpoint.hostname),
    credentialSource: browserApiKey ? "browser" : serverApiKey ? "server" : "none",
  };
}

function contentToText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => {
      if (typeof item === "string") return item;
      if (item && typeof item === "object" && "text" in item && typeof item.text === "string") return item.text;
      return "";
    })
    .join("")
    .trim();
}

function extractText(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const record = payload as Record<string, unknown>;
  if (typeof record.output_text === "string") return record.output_text.trim();

  const choices = record.choices;
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === "object") {
    const message = (choices[0] as Record<string, unknown>).message;
    if (message && typeof message === "object") {
      const text = contentToText((message as Record<string, unknown>).content);
      if (text) return text;
    }
    const text = contentToText((choices[0] as Record<string, unknown>).text);
    if (text) return text;
  }

  const content = contentToText(record.content);
  if (content) return content;

  const output = record.output;
  if (Array.isArray(output)) {
    const text = output
      .flatMap((item) => item && typeof item === "object" && Array.isArray((item as Record<string, unknown>).content) ? (item as Record<string, unknown>).content as unknown[] : [])
      .map((item) => item && typeof item === "object" && typeof (item as Record<string, unknown>).text === "string" ? (item as Record<string, unknown>).text as string : "")
      .join("")
      .trim();
    if (text) return text;
  }

  return "";
}

function buildRequest(config: ResolvedLlmConfig, prompt: string, testOnly: boolean, maxTokensOverride?: number) {
  const maxTokens = testOnly ? 80 : maxTokensOverride ?? 12000;
  const isDeepSeekV4 = /deepseek-v4/.test(config.model.toLowerCase());
  if (config.protocol === "anthropic") {
    return {
      headers: {
        "Content-Type": "application/json",
        ...(config.apiKey ? { "x-api-key": config.apiKey } : {}),
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: maxTokens,
        temperature: 0,
        messages: [{ role: "user", content: prompt }],
      }),
    };
  }

  if (config.protocol === "responses") {
    return {
      headers: {
        "Content-Type": "application/json",
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: config.model,
        store: false,
        input: prompt,
        max_output_tokens: maxTokens,
      }),
    };
  }

  return {
    headers: {
      "Content-Type": "application/json",
      ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
    },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        max_tokens: maxTokens,
        ...(isDeepSeekV4 ? { thinking: { type: "disabled" } } : {}),
        ...(isDeepSeekV4 ? { response_format: { type: "json_object" } } : {}),
        messages: [{ role: "user", content: prompt }],
      }),
  };
}

async function readResponseText(response: Response, maxBytes: number) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      totalBytes += chunk.value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel("response_too_large").catch(() => undefined);
        throw new Error(`模型接口响应过大，不能超过 ${Math.ceil(maxBytes / 1024 / 1024)} MB。`);
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export function getLlmErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "模型接口请求失败。";
}

export async function callLanguageModel(config: ResolvedLlmConfig, prompt: string, options: { testOnly?: boolean; maxTokens?: number; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<LlmCallResult> {
  if (!config.apiKey && !config.canCallWithoutKey) {
    throw new Error("没有可用的 API Key。");
  }
  const maxPromptBytes = options.testOnly ? 32 * 1024 : 6 * 1024 * 1024;
  if (new TextEncoder().encode(prompt).byteLength > maxPromptBytes) {
    throw new Error(`模型请求上下文过大，不能超过 ${Math.ceil(maxPromptBytes / 1024 / 1024)} MB，请减少项目输入或拆分文档。`);
  }

  const request = buildRequest(config, prompt, options.testOnly === true, options.maxTokens);
  const controller = new AbortController();
  const startedAt = Date.now();
  let success = false;
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  const remainingBudget = config.deadlineAt ? config.deadlineAt - startedAt : Infinity;
  if (remainingBudget <= 0) throw new Error("当前批次总时间预算已耗尽，请从检查点继续。");
  const timeoutMs = Math.min(options.timeoutMs ?? (options.testOnly ? 8_000 : 90_000), remainingBudget);
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const requestSignal = options.signal ?? config.signal;
  const abortRequest = () => controller.abort(requestSignal?.reason);
  if (requestSignal?.aborted) abortRequest();
  else requestSignal?.addEventListener("abort", abortRequest, { once: true });

  try {
    const response = await fetch(config.endpoint, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      redirect: "error",
      signal: controller.signal,
    });
    const rawText = await readResponseText(response, options.testOnly ? 512 * 1024 : 4 * 1024 * 1024);
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error(`鉴权失败（HTTP ${response.status}），请检查 API Key。`);
      }
      if (response.status === 404) {
        throw new Error("模型接口路径不存在（HTTP 404），请检查接口地址和模型名称。");
      }
      if (response.status === 429) {
        throw new Error("请求频率或额度受限（HTTP 429），请稍后重试或检查账户额度。");
      }
      if (response.status >= 500) {
        throw new Error(`模型服务暂时不可用（HTTP ${response.status}）。`);
      }
      throw new Error(`模型接口返回 HTTP ${response.status}。`);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawText);
    } catch {
      throw new Error("模型接口返回的不是有效 JSON。");
    }
    const text = extractText(payload);
    if (!text) throw new Error("模型接口没有返回文本内容。");
    const usage = payload && typeof payload === "object" && "usage" in payload ? payload.usage as Record<string, unknown> : null;
    const input = usage?.input_tokens ?? usage?.prompt_tokens;
    const output = usage?.output_tokens ?? usage?.completion_tokens;
    if (typeof input === "number" && Number.isFinite(input) && input >= 0) inputTokens = input;
    if (typeof output === "number" && Number.isFinite(output) && output >= 0) outputTokens = output;
    success = true;
    return { text, model: config.model, provider: config.provider };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      if (requestSignal?.aborted) throw new Error("生成请求已取消或当前批次总时间预算已耗尽；已通过的检查点仍可恢复。");
      throw new Error(`模型接口请求超时（${Math.round(timeoutMs / 1000)} 秒）。请检查网络、接口地址、模型名称或代理设置。`);
    }
    if (error instanceof TypeError) {
      throw new Error("无法连接模型接口，请检查网络、代理或接口地址。");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    config.onCall?.({ durationMs: Date.now() - startedAt, success, inputTokens, outputTokens });
    requestSignal?.removeEventListener("abort", abortRequest);
  }
}
