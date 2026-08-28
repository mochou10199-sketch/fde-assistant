const productionFlag = "production";

export const MAX_ASK_BODY_BYTES = 64 * 1024;
export const MAX_GENERATE_BODY_BYTES = 3 * 1024 * 1024;

const rateBuckets = new Map<string, { count: number; resetAt: number }>();
let rateLimitSchemaReady: Promise<boolean> | null = null;

export function isProductionRuntime() {
  return process.env.NODE_ENV === productionFlag || process.env.FDE_RUNTIME === productionFlag;
}

export function isAuthenticationRequired() {
  const configured = process.env.FDE_AUTH_REQUIRED?.trim().toLowerCase();
  if (configured === "false") return false;
  if (configured === "true") return true;
  return isProductionRuntime();
}

export function getRequestIdentity(request: Request) {
  const userId = request.headers.get("oai-authenticated-user-id")?.trim() ?? "";
  const email = request.headers.get("oai-authenticated-user-email")?.trim() ?? "";
  if (!userId || !email || userId.length > 256 || email.length > 320) return null;
  return { userId, email };
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function getRequestOwnerId(request: Request) {
  return getRequestIdentity(request)?.userId ?? (isProductionRuntime() ? "" : "local");
}

export function isLocalRequest(request: Request) {
  const hostname = new URL(request.url).hostname;
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

export function authenticationFailure(request: Request) {
  const localDevelopmentRequest = isLocalRequest(request) && process.env.FDE_AUTH_REQUIRED?.trim().toLowerCase() !== "true";
  if (!isAuthenticationRequired() || localDevelopmentRequest || getRequestIdentity(request)) return null;
  return jsonResponse(
    { mode: "blocked", error: "请先通过 ChatGPT 身份认证后再使用项目生成服务。" },
    { status: 401, headers: { "WWW-Authenticate": "ChatGPT" } },
  );
}

export async function readJsonBody<T>(request: Request, maxBytes: number): Promise<{ body: T } | { response: Response }> {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { response: jsonResponse({ error: `请求体过大，不能超过 ${Math.ceil(maxBytes / 1024)} KB。` }, { status: 413 }) };
  }

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return { response: jsonResponse({ error: "无法读取请求体，请重试。" }, { status: 400 }) };
  }
  if (new TextEncoder().encode(raw).byteLength > maxBytes) {
    return { response: jsonResponse({ error: `请求体过大，不能超过 ${Math.ceil(maxBytes / 1024)} KB。` }, { status: 413 }) };
  }

  try {
    return { body: JSON.parse(raw) as T };
  } catch {
    return { response: jsonResponse({ error: "请求体必须是合法 JSON。" }, { status: 400 }) };
  }
}

async function getRateLimitD1(): Promise<D1Database | null> {
  try {
    const workerModule = await import("cloudflare:workers") as unknown as { env?: { DB?: D1Database } };
    return workerModule.env?.DB ?? null;
  } catch {
    return null;
  }
}

async function persistentRateLimit(key: string, limit: number, windowMs: number) {
  const db = await getRateLimitD1();
  if (!db) return null;
  if (!rateLimitSchemaReady) {
    rateLimitSchemaReady = db.prepare(`
      CREATE TABLE IF NOT EXISTS request_rate_limits (
        bucket_key TEXT PRIMARY KEY NOT NULL,
        count INTEGER NOT NULL,
        reset_at INTEGER NOT NULL
      )
    `).run().then(() => true).catch(() => {
      rateLimitSchemaReady = null;
      return false;
    });
  }
  if (!(await rateLimitSchemaReady)) return null;

  const now = Date.now();
  const resetAt = now + windowMs;
  try {
    await db.prepare("DELETE FROM request_rate_limits WHERE reset_at < ?").bind(now - 60_000).run();
    await db.prepare(`
      INSERT INTO request_rate_limits (bucket_key, count, reset_at)
      VALUES (?, 1, ?)
      ON CONFLICT(bucket_key) DO UPDATE SET
        count = CASE WHEN request_rate_limits.reset_at <= ? THEN 1 ELSE request_rate_limits.count + 1 END,
        reset_at = CASE WHEN request_rate_limits.reset_at <= ? THEN excluded.reset_at ELSE request_rate_limits.reset_at END
    `).bind(key, resetAt, now, now).run();
    const row = await db.prepare("SELECT count, reset_at FROM request_rate_limits WHERE bucket_key = ? LIMIT 1").bind(key).first<{ count: number; reset_at: number }>();
    if (!row || !Number.isInteger(row.count) || !Number.isInteger(row.reset_at)) return null;
    return { count: row.count, resetAt: row.reset_at };
  } catch {
    return null;
  }
}

export async function rateLimitFailure(request: Request, bucket: string, limit: number, windowMs = 60_000) {
  const identity = getRequestIdentity(request)?.userId || request.headers.get("cf-connecting-ip") || "anonymous";
  const key = `${bucket}:${identity}`;
  const now = Date.now();
  const entry = await persistentRateLimit(key, limit, windowMs) ?? (() => {
    const current = rateBuckets.get(key);
    const next = !current || current.resetAt <= now ? { count: 0, resetAt: now + windowMs } : current;
    next.count += 1;
    rateBuckets.set(key, next);
    return next;
  })();

  // Keep the local fallback bounded when running without a D1 binding.
  if (rateBuckets.size > 2_000) {
    for (const [candidateKey, candidate] of rateBuckets) {
      if (candidate.resetAt <= now) rateBuckets.delete(candidateKey);
    }
  }

  if (entry.count <= limit) return null;
  const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  return jsonResponse(
    { mode: "blocked", error: "请求过于频繁，请稍后再试。", retryAfter },
    { status: 429, headers: { "Retry-After": String(retryAfter) } },
  );
}

export function jsonResponse(body: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(JSON.stringify(body), { ...init, headers });
}
