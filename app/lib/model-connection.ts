export type ModelConnectionMode = "model" | "local" | "fallback";

export type ModelConnectionConfig = {
  model: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
};

export type ModelConnectionResult = {
  mode: ModelConnectionMode;
  model?: string;
  provider?: string;
  error?: string;
};

type FetchModelConnection = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export async function probeModelConnection(
  config: ModelConnectionConfig,
  signal: AbortSignal,
  fetchModelConnection: FetchModelConnection = fetch,
): Promise<ModelConnectionResult> {
  const response = await fetchModelConnection("/api/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...config, question: "连接测试", testOnly: true }),
    redirect: "error",
    signal,
  });
  const data = await response.json().catch(() => ({})) as Partial<ModelConnectionResult>;
  // Never trust a success-shaped JSON body from an unsuccessful HTTP response.
  // A proxy, service worker, or intermediary can return a stale/malformed body;
  // the preflight must fail closed before enabling project generation.
  const mode: ModelConnectionMode = response.ok && (data.mode === "model" || data.mode === "local" || data.mode === "fallback") ? data.mode : "fallback";

  return {
    mode,
    model: typeof data.model === "string" ? data.model : undefined,
    provider: typeof data.provider === "string" ? data.provider : undefined,
    error: typeof data.error === "string" ? data.error : response.ok ? undefined : `连接测试请求失败（HTTP ${response.status}）。`,
  };
}
