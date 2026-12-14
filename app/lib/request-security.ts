const productionFlag = "production";
const trustedProxyFlag = "true";
const originalHostHeader = "x-fde-original-host";
const localClientHeader = "x-fde-local-client";

export const MAX_ASK_BODY_BYTES = 64 * 1024;
export const MAX_GENERATE_BODY_BYTES = 3 * 1024 * 1024;

const rateBuckets = new Map<string, { count: number; resetAt: number }>();
const maxLocalRateBuckets = 2_000;
let rateLimitSchemaReady: Promise<boolean> | null = null;

export function isProductionRuntime() {
  const configuredRuntime = process.env.FDE_RUNTIME?.trim().toLowerCase();
  if (configuredRuntime === "local" || configuredRuntime === "development" || configuredRuntime === "test") return false;
  if (configuredRuntime === productionFlag) return true;
  // `vinext dev` sets NODE_ENV=development. A missing runtime flag everywhere
  // else must fail closed so a public Worker cannot silently enable local DDL,
  // unauthenticated behavior, or unrestricted model routing.
  return process.env.NODE_ENV !== "development" && process.env.NODE_ENV !== "test";
}

export function isAuthenticationRequired(request?: Request) {
  const configured = process.env.FDE_AUTH_REQUIRED?.trim().toLowerCase();
  // Hosted generation is owner-scoped in D1. Never allow a public request to
  // disable authentication and then fall through without a stable owner.
  if (request && isHostedProductionRequest(request)) return true;
  if (configured === "false") return false;
  if (configured === "true") return true;
  return isProductionRuntime();
}

export function getRequestIdentity(request: Request) {
  const userId = request.headers.get("oai-authenticated-user-id")?.trim() ?? "";
  const email = request.headers.get("oai-authenticated-user-email")?.trim() ?? "";
  if (!userId || !email || userId.length > 256 || email.length > 320 || hasControlCharacter(`${userId}${email}`)) return null;
  return { userId, email };
}

function hasControlCharacter(value: string) {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x1f || code === 0x7f;
  });
}

export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function getRequestOwnerId(request: Request) {
  return getRequestIdentity(request)?.userId ?? (isLocalRequest(request) ? "local" : "");
}

export function isLocalRequest(request: Request) {
  const requestOrigin = getRequestOrigin(request);
  if (!requestOrigin || requestOrigin.protocol !== "http:") return false;
  const hostname = requestOrigin.hostname;
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}

function getRequestOrigin(request: Request) {
  // The local production proxy rewrites Host before forwarding to vinext. Only
  // trust its replacement header when this process explicitly opted into that
  // private proxy contract; a public caller must never be able to mark its
  // own request as local by sending the same header to a Worker.
  if (process.env.FDE_TRUSTED_PROXY?.trim().toLowerCase() === trustedProxyFlag) {
    const originalHost = request.headers.get(originalHostHeader)?.trim() ?? "";
    if (originalHost) {
      try {
        const parsed = new URL(`http://${originalHost}`);
        if (!parsed.username && !parsed.password && !parsed.search && !parsed.hash && parsed.pathname === "/") {
          // A public listener can receive a forged `Host: localhost`. The
          // secure Node proxy also attests whether the TCP peer was loopback;
          // without that attestation, a local-looking host is still hosted.
          const localClient = request.headers.get(localClientHeader)?.trim().toLowerCase() === trustedProxyFlag;
          if ((parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]" || parsed.hostname === "::1") && !localClient) return null;
          return parsed;
        }
      } catch {
        return null;
      }
      return null;
    }
  }

  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

export function isHostedProductionRequest(request: Request) {
  // A non-local request is a hosted/staging boundary even if an environment
  // variable was omitted during deployment. Failing closed here is safer than
  // silently enabling local auth, runtime DDL, or BYOK behavior on a public URL.
  return !isLocalRequest(request);
}

/** Reject browser requests that originate from another site. */
export function crossOriginFailure(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  try {
    // The desktop runtime forwards requests through a loopback proxy. The
    // upstream request URL contains the proxy's private port, while the
    // browser Origin contains the client-facing port. Compare against the
    // trusted client-facing origin when that proxy contract is active.
    const requestOrigin = getRequestOrigin(request);
    if (!requestOrigin || new URL(origin).origin !== requestOrigin.origin) {
      return jsonResponse({ error: "请求来源不受信任。" }, { status: 403 });
    }
  } catch {
    return jsonResponse({ error: "请求来源无效。" }, { status: 403 });
  }
  return null;
}

export function authenticationFailure(request: Request) {
  const localDevelopmentRequest = isLocalRequest(request) && process.env.FDE_AUTH_REQUIRED?.trim().toLowerCase() !== "true";
  const authRequired = isAuthenticationRequired(request);
  if (!authRequired || localDevelopmentRequest || getRequestIdentity(request)) return null;
  return jsonResponse(
    { mode: "blocked", error: "请先通过 ChatGPT 身份认证后再使用项目生成服务。" },
    { status: 401, headers: { "WWW-Authenticate": "ChatGPT" } },
  );
}

export async function readJsonBody<T>(request: Request, maxBytes: number): Promise<{ body: T } | { response: Response }> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return { response: jsonResponse({ error: "请求必须使用 application/json。" }, { status: 415 }) };
  }
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { response: jsonResponse({ error: `请求体过大，不能超过 ${Math.ceil(maxBytes / 1024)} KB。` }, { status: 413 }) };
  }

  let raw = "";
  if (request.body) {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let totalBytes = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        totalBytes += chunk.value.byteLength;
        // Do not call request.text() here: that would buffer an attacker-sized
        // body before applying the limit. Stop consuming as soon as the hard
        // byte budget is crossed, then release the stream.
        if (totalBytes > maxBytes) {
          await reader.cancel("request_too_large").catch(() => undefined);
          return { response: jsonResponse({ error: `请求体过大，不能超过 ${Math.ceil(maxBytes / 1024)} KB。` }, { status: 413 }) };
        }
        raw += decoder.decode(chunk.value, { stream: true });
      }
      raw += decoder.decode();
    } catch {
      return { response: jsonResponse({ error: "无法读取请求体，请重试。" }, { status: 400 }) };
    } finally {
      reader.releaseLock();
    }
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

type PersistentRateLimitResult = { count: number; resetAt: number } | { unavailable: true } | null;

async function persistentRateLimit(request: Request, key: string, limit: number, windowMs: number): Promise<PersistentRateLimitResult> {
  const hostedProduction = isHostedProductionRequest(request);
  const db = await getRateLimitD1();
  if (!db) return hostedProduction ? { unavailable: true } : null;
  if (!rateLimitSchemaReady) {
    rateLimitSchemaReady = hostedProduction
      ? Promise.resolve(true)
      : db.prepare(`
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
  if (!(await rateLimitSchemaReady)) return hostedProduction ? { unavailable: true } : null;

  const now = Date.now();
  const resetAt = now + windowMs;
  try {
    await db.prepare("DELETE FROM request_rate_limits WHERE reset_at < ?").bind(now - 60_000).run();
    const row = await db.prepare(`
      INSERT INTO request_rate_limits (bucket_key, count, reset_at)
      VALUES (?, 1, ?)
      ON CONFLICT(bucket_key) DO UPDATE SET
        count = CASE WHEN request_rate_limits.reset_at <= ? THEN 1 ELSE request_rate_limits.count + 1 END,
        reset_at = CASE WHEN request_rate_limits.reset_at <= ? THEN excluded.reset_at ELSE request_rate_limits.reset_at END
      RETURNING count, reset_at
    `).bind(key, resetAt, now, now).first<{ count: number; reset_at: number }>();
    if (!row || !Number.isInteger(row.count) || !Number.isInteger(row.reset_at)) return hostedProduction ? { unavailable: true } : null;
    return { count: row.count, resetAt: row.reset_at };
  } catch {
    return hostedProduction ? { unavailable: true } : null;
  }
}

export async function rateLimitFailure(request: Request, bucket: string, limit: number, windowMs = 60_000) {
  const authenticatedIdentity = getRequestIdentity(request)?.userId;
  const forwardedIp = request.headers.get("cf-connecting-ip")?.trim() ?? "";
  // A local client can provide arbitrary Cloudflare-style headers. Keep it in
  // one fallback bucket so those headers cannot shard the in-memory limiter.
  // On hosted requests the real D1 limiter is required before this fallback
  // can be used, so a forwarded address is only a fallback identity there.
  const identity = authenticatedIdentity
    || (isLocalRequest(request) ? "local" : forwardedIp && forwardedIp.length <= 128 && !hasControlCharacter(forwardedIp) ? forwardedIp : "anonymous");
  const key = `${bucket}:${identity}`;
  const now = Date.now();
  const persistent = await persistentRateLimit(request, key, limit, windowMs);
  if (persistent && "unavailable" in persistent) {
    return jsonResponse(
      { mode: "blocked", error: "请求限流服务暂时不可用，为避免绕过安全限制，请稍后重试。" },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }
  const entry = persistent ?? (() => {
    for (const [candidateKey, candidate] of rateBuckets) {
      if (candidate.resetAt <= now) rateBuckets.delete(candidateKey);
    }
    if (!rateBuckets.has(key) && rateBuckets.size >= maxLocalRateBuckets) {
      let oldestKey: string | undefined;
      let oldestResetAt = Number.POSITIVE_INFINITY;
      for (const [candidateKey, candidate] of rateBuckets) {
        if (candidate.resetAt < oldestResetAt) {
          oldestKey = candidateKey;
          oldestResetAt = candidate.resetAt;
        }
      }
      if (oldestKey) rateBuckets.delete(oldestKey);
    }
    const current = rateBuckets.get(key);
    const next = !current || current.resetAt <= now ? { count: 0, resetAt: now + windowMs } : current;
    next.count += 1;
    rateBuckets.set(key, next);
    return next;
  })();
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
