import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

async function loadModelConnectionModule() {
  const source = await readFile(new URL("../app/lib/model-connection.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

const config = {
  model: "deepseek-v4-flash",
  provider: "DeepSeek",
  baseUrl: "https://api.deepseek.com/chat/completions",
  apiKey: "test-key",
};

test("preflight sends a lightweight test request and accepts a real model response", async () => {
  const { probeModelConnection } = await loadModelConnectionModule();
  let captured;
  const result = await probeModelConnection(config, new AbortController().signal, async (input, init) => {
    captured = { input, init };
    return Response.json({ mode: "model", model: "deepseek-v4-flash", provider: "DeepSeek" });
  });

  assert.equal(captured.input, "/api/ask");
  assert.equal(captured.init.method, "POST");
  assert.deepEqual(JSON.parse(captured.init.body), { ...config, question: "连接测试", testOnly: true });
  assert.deepEqual(result, { mode: "model", model: "deepseek-v4-flash", provider: "DeepSeek", error: undefined });
});

test("preflight preserves explicit local and fallback failures", async () => {
  const { probeModelConnection } = await loadModelConnectionModule();
  const local = await probeModelConnection(config, new AbortController().signal, async () => Response.json({ mode: "local", error: "未配置 API Key" }));
  const fallback = await probeModelConnection(config, new AbortController().signal, async () => Response.json({ mode: "fallback", error: "鉴权失败" }));

  assert.deepEqual(local, { mode: "local", model: undefined, provider: undefined, error: "未配置 API Key" });
  assert.deepEqual(fallback, { mode: "fallback", model: undefined, provider: undefined, error: "鉴权失败" });
});

test("preflight fails closed for malformed or unsuccessful responses", async () => {
  const { probeModelConnection } = await loadModelConnectionModule();
  const malformed = await probeModelConnection(config, new AbortController().signal, async () => new Response("not-json", { status: 200 }));
  const unavailable = await probeModelConnection(config, new AbortController().signal, async () => new Response("", { status: 503 }));
  const spoofedSuccess = await probeModelConnection(config, new AbortController().signal, async () => Response.json({ mode: "model", model: config.model, provider: config.provider }, { status: 502 }));

  assert.equal(malformed.mode, "fallback");
  assert.equal(unavailable.mode, "fallback");
  assert.equal(spoofedSuccess.mode, "fallback");
  assert.match(spoofedSuccess.error, /HTTP 502/);
  assert.match(unavailable.error, /HTTP 503/);
});
