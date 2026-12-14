import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

async function callApi(path, body, headers = { "content-type": "application/json" }, requestOrigin = "http://localhost") {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}-${Math.random()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request(`${requestOrigin}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("server-renders the FDE assistant workbench", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>FDE助手<\/title>/i);
  assert.match(html, /FDE助手/);
  assert.match(html, /需求拆解/);
  assert.match(html, /项目说明/);
  assert.match(html, /目标用户/);
  assert.match(html, /可点击原型/);
  assert.match(html, /技术可行性/);
  assert.match(html, /生成项目落地包/);
  assert.match(html, /生成状态/);
  assert.match(html, /等待你的输入/);
  assert.match(html, /大模型配置/);
  assert.match(html, /自动识别配置/);
  assert.match(html, /测试连接/);
  assert.match(html, /最近调用状态/);
  assert.match(html, /模型名称/);
  assert.doesNotMatch(html, /codex-preview/i);
});

test("keeps AI access server-side and documents local configuration", async () => {
  const [route, generateRoute, llm, component, markdown, readiness, config, packageJson, generationStore, projectValidation, worker] = await Promise.all([
    readFile(new URL("../app/api/ask/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/api/generate/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/lib/llm.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/components/FDEWorkbench.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/lib/markdown-export.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/lib/readiness.ts", import.meta.url), "utf8"),
    readFile(new URL("../.env.example", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
    readFile(new URL("../app/lib/generation-store.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/lib/project-validation.ts", import.meta.url), "utf8"),
    readFile(new URL("../worker/index.ts", import.meta.url), "utf8"),
  ]);

  assert.match(route, /testOnly/);
  assert.match(route, /crossOriginFailure/);
  assert.match(route, /mode: "model"/);
  assert.match(route, /当前请求没有可用的 API Key/);
  assert.match(route, /合法 JSON 对象/);
  assert.match(generateRoute, /callLanguageModel/);
  assert.match(generateRoute, /normalizeProject/);
  assert.match(generateRoute, /decomposition/);
  assert.match(generateRoute, /engineering/);
  assert.match(generateRoute, /productPrompt/);
  assert.match(generateRoute, /engineeringDocumentsPrompt/);
  assert.match(generateRoute, /engineeringSystemPrompt/);
  assert.match(generateRoute, /engineeringQualityPrompt/);
  assert.match(generateRoute, /engineeringOperationsPrompt/);
  assert.match(generateRoute, /callStructuredJson/);
  assert.match(generateRoute, /documentBlueprints/);
  assert.match(generateRoute, /documentBriefs/);
  assert.match(generateRoute, /materializeDocumentRegistry/);
  assert.match(generateRoute, /failureKind/);
  assert.match(generateRoute, /version/);
  assert.match(generateRoute, /apiContracts/);
  assert.match(generateRoute, /stateModels/);
  assert.match(generateRoute, /nonFunctionalRequirements/);
  assert.match(generateRoute, /traceability/);
  assert.match(generateRoute, /auditProject/);
  assert.match(generateRoute, /auditAndReviseProject/);
  assert.match(generateRoute, /开发准入审计/);
  assert.match(generateRoute, /export async function GET/);
  assert.match(generateRoute, /claimGenerationBatch/);
  assert.match(generateRoute, /checkpointPromptContext/);
  assert.match(generateRoute, /checkpointPersisted/);
  assert.match(generateRoute, /生产环境必须使用可恢复的分批生成入口/);
  assert.match(generateRoute, /readGenerationJob/);
  assert.match(generateRoute, /nextBatch/);
  assert.match(generateRoute, /userStory/);
  assert.match(generateRoute, /systemActions/);
  assert.match(generateRoute, /expectedEvidence/);
  assert.match(generateRoute, /definitionOfDone/);
  assert.match(generateRoute, /DOCS-DEPTH/);
  assert.match(generateRoute, /implementationMarkers/);
  assert.match(generateRoute, /hasImplementationDetail/);
  assert.match(generateRoute, /不要压缩为一句空泛描述/);
  assert.match(llm, /process\.env\.OPENAI_API_KEY/);
  assert.match(llm, /hasServerLlmCredential/);
  assert.match(llm, /enforceProductionPolicy/);
  assert.match(llm, /https:\/\/api\.openai\.com\/v1\/responses/);
  assert.match(llm, /anthropic-version/);
  assert.match(llm, /8_000/);
  assert.match(llm, /response_format/);
  assert.match(llm, /thinking/);
  assert.match(llm, /鉴权失败/);
  assert.match(llm, /模型接口路径不存在/);
  assert.match(llm, /无法连接模型接口/);
  assert.match(llm, /redirect: "error"/);
  assert.match(llm, /credentialSource/);
  assert.match(component, /deepseek-v4-flash/);
  assert.match(component, /normalizeModelName/);
  assert.match(component, /probeModelConnection/);
  assert.match(component, /正在自动执行生成前连接检查/);
  assert.match(component, /通过后将自动从第/);
  assert.match(component, /生成检查点未被清除/);
  assert.match(component, /模型连接正常；当前批次因/);
  assert.match(component, /data\.failureKind === "connection_error"/);
  assert.match(component, /function resetForNewGeneration/);
  assert.match(component, /function handleIdeaChange/);
  assert.match(component, /setGenerationStep\(0\);\s*setCompletedStageCount\(0\);/);
  assert.match(component, /disabled=\{projectStatus === "generating"\}/);
  assert.match(component, /window\.setTimeout\(\(\) => URL\.revokeObjectURL\(url\), 1_000\)/);
  assert.match(component, /const checkpointCleared = clearGenerationCheckpoint\(\)/);
  assert.match(component, /重新输入重新生成/);
  assert.match(component, /旧版本已保留在项目历史中/);
  assert.match(component, /error-stage-actions/);
  assert.match(component, /hasCheckpoint \? onResume/);
  assert.match(component, /onResume=\{\(\) => void generateProject\(\)\}/);
  assert.match(component, /savedDraftStorageKey/);
  assert.match(component, /generationIdRef/);
  assert.match(component, /activeStage === "docs"/);
  assert.match(component, /重新审计修改/);
  assert.match(component, /server-recovery-card/);
  assert.match(component, /toastTimer/);
  assert.match(component, /isHostedBrowser/);
  assert.match(component, /每位用户可单独配置/);
  assert.match(component, /需输入模型密钥/);
  assert.match(component, /当前用户的 API Key/);
  assert.match(component, /setServerModelDefaults\(serverDefaults\)/);
  assert.match(component, /setModelConfig\(\(current\) => current\.apiKey \? current : serverDefaults\)/);
  assert.doesNotMatch(component, /saved\.idea === rawIdea && saved\.model === modelConfig\.model/);
  assert.doesNotMatch(component, /disabled=\{isHostedEnvironment\}/);
  const effectiveModelConfigSource = component.slice(component.indexOf("function getEffectiveModelConfig"), component.indexOf("function describeModelConnection"));
  assert.match(effectiveModelConfigSource, /apiKey: modelDraft\.apiKey/);
  assert.match(component, /deepseek-v4\(\?:/);
  assert.match(component, /<ErrorStage /);
  assert.match(component, /const savedProject = saveProjectSnapshot/);
  assert.match(component, /const checkpointSaved = saveGenerationCheckpoint/);
  assert.match(component, /else if \(checkpointSaved\)/);
  assert.match(component, /if \(savedProject\) \{\s*const draftCleared = clearSavedDraft\(\);\s*const checkpointCleared = clearGenerationCheckpoint\(\);/);
  assert.match(component, /本机保存失败；检查点已保留/);
  assert.match(component, /本机无法保存；请立即导出结果/);
  assert.match(component, /let configPersisted = false/);
  assert.match(component, /let secretPersisted = !nextConfig\.apiKey/);
  assert.match(component, /未能持久化；请勿刷新页面并尽快测试连接/);
  assert.match(component, /持久化配置删除失败/);
  assert.match(component, /canResumeGeneration && generationIdRef\.current/);
  assert.match(component, /将使用服务端记录继续/);
  assert.match(component, /本机未能保存最新项目状态；当前页面结果仍可导出/);
  assert.match(component, /本机未能保存当前草稿；当前页面结果仍可继续编辑/);
  assert.match(component, /generationCheckpointRef\.current/);
  assert.match(component, /仅保留在当前页面内/);
  assert.match(component, /generation-persistence-warning/);
  assert.match(component, /生成检查点仍保留，请检查浏览器存储权限/);
  assert.match(component, /output-\$\{index\}/);
  assert.doesNotMatch(component, /key=\{(?:item|step|tag)\}/, "重复模型文本不得作为 React 列表 key");
  assert.match(component, /setPersistenceWarning\(""\);\s+let checkpoint/);
  assert.match(component, /function clearGenerationCheckpoint\(\)[\s\S]*return !hasStorage \|\| cleared/);
  assert.match(component, /saved\.nextBatch > 0 && saved\.nextBatch <= 24/);
  assert.match(component, /projectIdeaMatches/);
  assert.match(component, /const restored = saved && draft/);
  assert.match(component, /本机完整项目已保存，但旧草稿或生成检查点未能完全清除/);
  assert.match(component, /旧项目副本未能完全清除/);
  assert.match(component, /redirect: "error"/);
  assert.match(await readFile(new URL("../app/lib/model-connection.ts", import.meta.url), "utf8"), /redirect: "error"/);
  const generateProjectSource = component.slice(component.indexOf("async function generateProject"), component.indexOf("function resetProject"));
  assert.ok(generateProjectSource.indexOf("generationCheckpointStorageKey") < generateProjectSource.indexOf("if (!modelConfig.configured && !serverModelConfigured)"), "生成前必须先恢复检查点，再检查模型配置");
  const preflightGuardSource = generateProjectSource.slice(generateProjectSource.indexOf('if (modelTestStatus !== "model")'), generateProjectSource.indexOf("const requestController = new AbortController()"));
  assert.doesNotMatch(preflightGuardSource, /setCompletedStageCount\(0\)/, "自动预检失败不得清空已恢复进度");
  assert.doesNotMatch(preflightGuardSource, /setProject\(emptyProject/, "自动预检失败不得覆盖已恢复项目状态");
  assert.match(component, /不会使用演示数据生成报告/);
  assert.match(component, /导出工程交付包/);
  assert.match(component, /createMarkdownDocuments/);
  assert.match(component, /开发准入审查/);
  assert.match(component, /canExport/);
  assert.doesNotMatch(component, /导出 Word/);
  assert.doesNotMatch(component, /createProjectDocx/);
  assert.equal((component.match(/<span>接口地址<\/span>/g) ?? []).length, 1);
  assert.match(generateRoute, /模型生成（基于客户输入，待确认）/);
  assert.doesNotMatch(component, /天猫双 11/);
  assert.match(markdown, /createMarkdownDocuments/);
  assert.match(markdown, /createMarkdownZip/);
  assert.match(markdown, /stages\//);
  assert.match(markdown, /features\//);
  assert.match(markdown, /TRACEABILITY/);
  assert.match(markdown, /DEVELOPMENT-READINESS/);
  assert.match(markdown, /renderReadiness/);
  assert.match(markdown, /功能级验收标准/);
  assert.match(markdown, /预期证据/);
  assert.match(markdown, /完成定义/);
  assert.match(markdown, /生命周期/);
  assert.match(markdown, /未提供，待确认/);
  assert.doesNotMatch(route, /project-query/);
  assert.doesNotMatch(route, /resolveProjectQuestion/);
  assert.match(config, /OPENAI_API_KEY=/);
  assert.match(config, /OPENAI_BASE_URL=/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);
  assert.doesNotMatch(route, /NEXT_PUBLIC_OPENAI_API_KEY/);
  assert.match(readiness, /READINESS_THRESHOLD/);
  assert.match(readiness, /DOCS-TRACE-COVERAGE/);
  assert.match(readiness, /hasTaskCycle/);
  assert.match(readiness, /DOCS-IMPLEMENTATION-DETAIL/);
  assert.match(readiness, /DOCS-UNIQUE-CONTENT/);
  assert.match(generationStore, /active_started_at < datetime\('now', '-8 minutes'\)/);
  assert.match(generationStore, /expireStaleRunningJobs/);
  assert.match(generationStore, /updated_at < datetime\('now', '-\$\{staleRunningJobMinutes\} minutes'\)/);
  assert.doesNotMatch(generationStore, /staleBefore/);
  assert.match(route, /isJsonObject/);
  assert.match(generateRoute, /请求体必须是 JSON 对象/);
  assert.match(generateRoute, /serverModelConfigured/);
  assert.match(generateRoute, /findActiveGenerationJob/);
  assert.match(generateRoute, /export async function DELETE/);
  assert.match(generateRoute, /deleteGenerationJob/);
  assert.match(generateRoute, /新的生产任务必须从第一个批次开始/);
  assert.match(generationStore, /Production schema changes must come/);
  assert.match(generationStore, /generation_jobs_one_running_per_owner_idx/);
  assert.match(generationStore, /export async function releaseGenerationBatch/);
  assert.match(generateRoute, /releaseGenerationBatch/);
  assert.match(generateRoute, /当前批次已释放，请重试/);
  assert.match(generateRoute, /nextBatch < totalPipelineBatches\) return 7/);
  assert.match(generateRoute, /unsafeObjectKeys/);
  assert.match(generateRoute, /unsafeObjectKeys\.has\(field\)/);
  assert.match(generateRoute, /unsafeObjectKeys\.has\(key\)/);
  assert.match(component, /from "\.\.\/lib\/project-validation"/);
  assert.match(projectValidation, /function isUser/);
  assert.match(projectValidation, /function isArchitectureItem/);
  assert.match(projectValidation, /function isReadinessCheck/);
  assert.match(projectValidation, /function isEngineering/);
  assert.match(projectValidation, /auditProject\(value as Project, validatedReadiness\.revisionCount\)/);
  assert.match(projectValidation, /value\.checks\.every\(isReadinessCheck\)/);
  assert.match(worker, /!env\.ASSETS \|\| !env\.IMAGES/);
  assert.match(worker, /Internal Server Error/);
});

test("returns explicit local mode without credentials", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    const response = await callApi("/api/generate", {
      idea: "做一个帮助小团队管理客户跟进的工具",
      model: "test-model",
      provider: "OpenAI 兼容接口",
      baseUrl: "https://example.com/v1/chat/completions",
      apiKey: "",
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.mode, "local");
    assert.equal(payload.model, "test-model");
    assert.equal(payload.project, undefined);
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});

test("returns a client error for invalid model configuration", async () => {
  const invalidConfig = {
    idea: "做一个帮助小团队管理客户跟进的工具",
    model: "test-model",
    provider: "OpenAI 兼容接口",
    baseUrl: "https://example.com/v1/chat/completions?unexpected=query",
    apiKey: "test-key",
  };

  for (const path of ["/api/ask", "/api/generate"]) {
    const response = await callApi(path, path === "/api/ask" ? { ...invalidConfig, question: "测试", testOnly: true } : invalidConfig);
    assert.equal(response.status, 400, `${path} should reject invalid model configuration`);
    assert.match((await response.json()).error, /查询参数|配置/);
  }
});

test("rejects null and array request bodies with a client error", async () => {
  for (const path of ["/api/ask", "/api/generate"]) {
    const response = await callApi(path, null);
    assert.equal(response.status, 400, `${path} should reject null bodies`);
    const payload = await response.json();
    assert.match(payload.error, /JSON 对象/);
  }

  const response = await callApi("/api/ask", []);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /JSON 对象/);
});

test("does not answer project facts without a real data source", async () => {
  const response = await callApi("/api/ask", { question: "现在所有项目进展如何？" });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.mode, "local");
  assert.equal(payload.result.kind, "no_data");
  assert.deepEqual(payload.result.projects, []);
  assert.match(payload.error, /未接入真实项目资料源/);
});

test("rejects cross-origin and non-JSON API requests before processing input", async () => {
  const crossOrigin = await callApi("/api/ask", { question: "测试" }, { "content-type": "application/json", origin: "https://attacker.example" });
  assert.equal(crossOrigin.status, 403);
  assert.match((await crossOrigin.json()).error, /来源/);

  const wrongContentType = await callApi("/api/ask", { question: "测试" }, { "content-type": "text/plain" });
  assert.equal(wrongContentType.status, 415);
  assert.match((await wrongContentType.json()).error, /application\/json/);
});

test("requires authenticated identity on non-local requests by default", async () => {
  const previousRuntime = process.env.FDE_RUNTIME;
  const previousAuth = process.env.FDE_AUTH_REQUIRED;
  delete process.env.FDE_RUNTIME;
  delete process.env.FDE_AUTH_REQUIRED;
  try {
    const response = await callApi("/api/ask", { question: "测试" }, { "content-type": "application/json" }, "https://public.example");
    assert.equal(response.status, 401);
    assert.match((await response.json()).error, /身份认证/);
  } finally {
    if (previousRuntime === undefined) delete process.env.FDE_RUNTIME;
    else process.env.FDE_RUNTIME = previousRuntime;
    if (previousAuth === undefined) delete process.env.FDE_AUTH_REQUIRED;
    else process.env.FDE_AUTH_REQUIRED = previousAuth;
  }
});

test("does not allow a hosted request to disable owner authentication", async () => {
  const previousAuth = process.env.FDE_AUTH_REQUIRED;
  process.env.FDE_AUTH_REQUIRED = "false";
  try {
    const response = await callApi("/api/ask", { question: "测试" }, { "content-type": "application/json" }, "https://public.example");
    assert.equal(response.status, 401);
    assert.match((await response.json()).error, /身份认证/);
  } finally {
    if (previousAuth === undefined) delete process.env.FDE_AUTH_REQUIRED;
    else process.env.FDE_AUTH_REQUIRED = previousAuth;
  }
});

test("D1 migrations enforce one running job per owner and release leases safely", async () => {
  const db = new DatabaseSync(":memory:");
  const migrationFiles = [
    "0000_quick_jack_murdock.sql",
    "0001_nice_harry_osborn.sql",
    "0002_bright_sleeper.sql",
    "0003_lethal_morbius.sql",
    "0004_lying_freak.sql",
    "0005_loving_hairball.sql",
  ];
  for (const migrationFile of migrationFiles) {
    const sql = await readFile(new URL(`../drizzle/${migrationFile}`, import.meta.url), "utf8");
    for (const statement of sql.split("--> statement-breakpoint").map((value) => value.trim()).filter(Boolean)) db.exec(statement);
  }

  const insert = db.prepare("INSERT INTO generation_jobs (generation_id, owner_id, idea, model, next_batch, checkpoint_json, status) VALUES (?, ?, ?, ?, 0, '{}', 'running')");
  insert.run("job-a", "owner-1", "idea", "model");
  assert.throws(() => insert.run("job-b", "owner-1", "idea", "model"), /UNIQUE|constraint/i);
  db.prepare("UPDATE generation_jobs SET status = 'paused' WHERE generation_id = 'job-a'").run();
  insert.run("job-b", "owner-1", "idea", "model");
  assert.equal(db.prepare("SELECT status FROM generation_jobs WHERE generation_id = 'job-a'").get().status, "paused");
  db.prepare("DELETE FROM generation_jobs WHERE generation_id = 'job-b'").run();
  db.prepare("UPDATE generation_jobs SET status = 'running' WHERE generation_id = 'job-a'").run();

  const claim = db.prepare("UPDATE generation_jobs SET active_batch = 0, active_token = 'token-a', active_started_at = CURRENT_TIMESTAMP WHERE generation_id = 'job-a' AND owner_id = 'owner-1' AND next_batch = 0 AND (active_batch IS NULL OR active_started_at IS NULL OR active_started_at < datetime('now', '-8 minutes'))").run();
  assert.equal(claim.changes, 1);
  const release = db.prepare("UPDATE generation_jobs SET status = 'failed', error_text = 'temporary failure', active_batch = NULL, active_token = NULL, active_started_at = NULL WHERE generation_id = 'job-a' AND owner_id = 'owner-1' AND next_batch = 0 AND active_batch = 0 AND active_token = 'token-a'").run();
  assert.equal(release.changes, 1);
  assert.deepEqual({ ...db.prepare("SELECT status, active_batch, active_token, error_text FROM generation_jobs WHERE generation_id = 'job-a'").get() }, {
    status: "failed",
    active_batch: null,
    active_token: null,
    error_text: "temporary failure",
  });
  const retry = db.prepare("UPDATE generation_jobs SET active_batch = 0, active_token = 'token-b', active_started_at = CURRENT_TIMESTAMP, status = 'running' WHERE generation_id = 'job-a' AND owner_id = 'owner-1' AND next_batch = 0 AND (active_batch IS NULL OR active_started_at IS NULL OR active_started_at < datetime('now', '-8 minutes'))").run();
  assert.equal(retry.changes, 1);

  db.prepare("INSERT INTO generation_jobs (generation_id, owner_id, idea, model, next_batch, checkpoint_json, status, updated_at) VALUES (?, ?, ?, ?, 0, '{}', 'running', datetime('now', '-11 minutes'))").run("job-stale", "owner-2", "idea", "model");
  const expired = db.prepare("UPDATE generation_jobs SET status = 'failed', error_text = 'expired', active_batch = NULL, active_token = NULL, active_started_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE status = 'running' AND updated_at < datetime('now', '-10 minutes')").run();
  assert.equal(expired.changes, 1);
  assert.deepEqual({ ...db.prepare("SELECT status, active_batch, active_token FROM generation_jobs WHERE generation_id = 'job-stale'").get() }, {
    status: "failed",
    active_batch: null,
    active_token: null,
  });
});
