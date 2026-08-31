import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

async function loadRequestSecurityModule() {
  const source = await readFile(new URL("../app/lib/request-security.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

async function loadLlmModule() {
  const source = await readFile(new URL("../app/lib/llm.ts", import.meta.url), "utf8");
  const standalone = source.replace(
    'import { isProductionRuntime } from "./request-security";\n',
    "const isProductionRuntime = () => process.env.NODE_ENV === \"production\" || process.env.FDE_RUNTIME === \"production\";\n",
  );
  const output = ts.transpileModule(standalone, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

test("production server credentials cannot be redirected by browser model fields", async () => {
  const previous = {
    runtime: process.env.FDE_RUNTIME,
    key: process.env.OPENAI_API_KEY,
    model: process.env.OPENAI_MODEL,
    baseUrl: process.env.OPENAI_BASE_URL,
  };
  process.env.FDE_RUNTIME = "production";
  process.env.OPENAI_API_KEY = "server-secret";
  process.env.OPENAI_MODEL = "server-approved-model";
  process.env.OPENAI_BASE_URL = "https://api.openai.com/v1/responses";
  try {
    const { resolveLlmConfig } = await loadLlmModule();
    const serverConfig = resolveLlmConfig({ model: "expensive-user-model", provider: "Evil", baseUrl: "https://evil.api.openai.com/v1/responses", apiKey: "" }, { allowBrowserCredentials: false, enforceProductionPolicy: true });
    assert.equal(serverConfig.model, "server-approved-model");
    assert.equal(serverConfig.baseUrl, "https://api.openai.com/v1/responses");
    assert.equal(serverConfig.apiKey, "server-secret");
    assert.equal(serverConfig.credentialSource, "server");

    const byokConfig = resolveLlmConfig({ model: "user-model", provider: "OpenAI", baseUrl: "https://api.openai.com/v1/responses", apiKey: "user-secret" }, { allowBrowserCredentials: true, enforceProductionPolicy: true });
    assert.equal(byokConfig.model, "user-model");
    assert.equal(byokConfig.apiKey, "user-secret");
    assert.equal(byokConfig.credentialSource, "browser");

    assert.throws(() => resolveLlmConfig({ model: "user-model", baseUrl: "https://evil.api.openai.com/v1/responses", apiKey: "user-secret" }, { allowBrowserCredentials: true, enforceProductionPolicy: true }), /允许列表/);
    assert.throws(() => resolveLlmConfig({ model: "user-model", baseUrl: "https://api.openai.com/v1/responses?token=leak", apiKey: "user-secret" }, { allowBrowserCredentials: true, enforceProductionPolicy: true }), /查询参数/);
  } finally {
    if (previous.runtime === undefined) delete process.env.FDE_RUNTIME;
    else process.env.FDE_RUNTIME = previous.runtime;
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous.key;
    if (previous.model === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previous.model;
    if (previous.baseUrl === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = previous.baseUrl;
  }
});

test("server model summaries never expose URL credentials or query tokens", async () => {
  const previous = {
    runtime: process.env.FDE_RUNTIME,
    key: process.env.OPENAI_API_KEY,
    model: process.env.OPENAI_MODEL,
    baseUrl: process.env.OPENAI_BASE_URL,
  };
  process.env.FDE_RUNTIME = "production";
  process.env.OPENAI_API_KEY = "server-secret";
  process.env.OPENAI_MODEL = "server-model";
  process.env.OPENAI_BASE_URL = "https://provider.example/v1/chat/completions?api_key=query-secret";
  try {
    const { getServerLlmSummary } = await loadLlmModule();
    const summary = getServerLlmSummary();
    assert.equal(summary.baseUrl, "https://provider.example");
    assert.doesNotMatch(summary.baseUrl, /query-secret/);

    process.env.OPENAI_BASE_URL = "https://user:password@provider.example/v1/chat/completions";
    const userInfoSummary = getServerLlmSummary();
    assert.equal(userInfoSummary.baseUrl, "https://provider.example");
    assert.doesNotMatch(userInfoSummary.baseUrl, /user|password/);
  } finally {
    if (previous.runtime === undefined) delete process.env.FDE_RUNTIME;
    else process.env.FDE_RUNTIME = previous.runtime;
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous.key;
    if (previous.model === undefined) delete process.env.OPENAI_MODEL;
    else process.env.OPENAI_MODEL = previous.model;
    if (previous.baseUrl === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = previous.baseUrl;
  }
});

test("request body limits stop consuming a stream as soon as the byte budget is crossed", async () => {
  const { readJsonBody } = await loadRequestSecurityModule();
  const maxBytes = 16;
  let deliveredAfterLimit = false;
  let pullCount = 0;
  const body = new ReadableStream({
    pull(controller) {
      pullCount += 1;
      if (pullCount === 1) {
        controller.enqueue(new TextEncoder().encode('{"ok":'));
      } else if (pullCount === 2) {
        controller.enqueue(new Uint8Array(maxBytes));
      } else {
        deliveredAfterLimit = true;
        controller.enqueue(new TextEncoder().encode("true}"));
        controller.close();
      }
    },
  });
  const request = new Request("http://localhost/api/ask", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    // Required by Node's Request implementation for a streaming body.
    duplex: "half",
  });
  const parsed = await readJsonBody(request, maxBytes);
  assert.ok("response" in parsed);
  assert.equal(parsed.response.status, 413);
  assert.equal(deliveredAfterLimit, false);
});

test("model response size errors are preserved when stream cancellation fails", async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1));
    },
    cancel() {
      return Promise.reject(new Error("cancel failed"));
    },
  }), { status: 200 });
  try {
    const { callLanguageModel } = await loadLlmModule();
    await assert.rejects(
      callLanguageModel({
        model: "test-model",
        provider: "OpenAI",
        baseUrl: "https://api.openai.com/v1/responses",
        apiKey: "test-key",
        endpoint: "https://api.openai.com/v1/responses",
        protocol: "responses",
        canCallWithoutKey: false,
        credentialSource: "browser",
      }, "test prompt", { timeoutMs: 1_000 }),
      /模型接口响应过大/,
    );
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("does not classify HTTPS loopback or control-character identity headers as local identity", async () => {
  const { getRequestIdentity, getRequestOwnerId, isLocalRequest } = await loadRequestSecurityModule();
  const secureLoopback = new Request("https://localhost/api/ask");
  assert.equal(isLocalRequest(secureLoopback), false);
  assert.equal(getRequestOwnerId(secureLoopback), "");

  const malformedIdentity = new Request("https://public.example/api/ask", {
    headers: {
      "oai-authenticated-user-id": "user-\t-1",
      "oai-authenticated-user-email": "user@example.com",
    },
  });
  assert.equal(getRequestIdentity(malformedIdentity), null);
});
