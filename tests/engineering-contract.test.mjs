import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

async function loadEngineeringContract() {
  const source = await readFile(new URL("../app/lib/engineering-contract.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

test("entity contract accepts concise semantic descriptions instead of arbitrary padding", async () => {
  const { hasEntityLifecycleCoverage, hasEntityPurpose, hasRetentionPolicy } = await loadEngineeringContract();

  assert.equal(hasEntityPurpose("保存项目输入、状态和版本引用"), true);
  assert.equal(hasEntityLifecycleCoverage(["创建草稿", "提交后生成版本", "失败保留输入", "删除前执行审计"]), true);
  assert.equal(hasRetentionPolicy("保存期限和删除规则由客户确认"), true);
});

test("engineering system contract accepts the near-boundary fields from the failure report", async () => {
  const {
    hasApiExample,
    hasApiPurpose,
    hasAuthPolicy,
    hasErrorDetail,
    hasErrorTrigger,
    hasFailureHandling,
    hasFieldDescription,
    hasIdempotencyPolicy,
    hasModuleResponsibility,
    hasNfrCategory,
    normalizeApiExample,
    hasRateLimitPolicy,
    hasRetryPolicy,
    hasSideEffectsDescription,
    hasTestStrategy,
    hasTimeoutPolicy,
  } = await loadEngineeringContract();

  assert.equal(hasModuleResponsibility("负责后端业务编排、权限校验和结果返回"), true);
  assert.equal(hasApiPurpose("查询项目生成状态"), true);
  assert.equal(hasAuthPolicy("按租户权限校验"), true);
  assert.equal(hasIdempotencyPolicy("请求键去重避免重复生成"), true);
  assert.equal(hasTimeoutPolicy("120秒超时"), true);
  assert.equal(hasRetryPolicy("网络失败重试"), true);
  assert.equal(hasRateLimitPolicy("按租户限流"), true);
  assert.equal(hasApiExample("status=queued"), true);
  assert.equal(hasApiExample('{"customerCode":"C001","period":"2026-08"}', ["customerCode", "period"]), true);
  assert.equal(hasApiExample("customerCode=C001; period=2026-08", ["customerCode", "period"]), true);
  assert.equal(hasApiExample("customerCode=C001", ["projectId", "requestId"]), false);
  assert.equal(hasApiExample("无", ["customerCode"]), false);
  assert.equal(hasSideEffectsDescription("写入版本并记录审计"), true);
  assert.equal(hasFieldDescription("项目标识"), true);
  assert.equal(hasFailureHandling("失败时保留输入并允许重试"), true);
  assert.equal(hasTestStrategy("使用接口测试验证状态"), true);
  assert.equal(hasErrorDetail("输入字段错误"), true);
  assert.equal(hasErrorTrigger("当请求字段缺失或格式不符合契约时触发"), true);
  assert.equal(hasErrorTrigger("输入错误"), false);
  assert.equal(hasNfrCategory("可靠性"), true);
  assert.equal(hasNfrCategory("这是一段非常冗长且不适合作为分类标签的非功能需求说明文字"), false);
  assert.equal(normalizeApiExample({ customerCode: "C001" }), '{"customerCode":"C001"}');
  assert.equal(normalizeApiExample("```json\n{\"status\":\"queued\"}\n```"), '{"status":"queued"}');
});

test("entity contract rejects filler and incomplete lifecycle semantics", async () => {
  const { hasEntityLifecycleCoverage, hasEntityPurpose, hasRetentionPolicy, missingEntityLifecyclePhases } = await loadEngineeringContract();

  assert.equal(hasEntityPurpose("这是一段长度很长但没有说明职责和业务行为的占位文本"), false);
  assert.equal(hasRetentionPolicy("这是一段长度足够但没有实际策略的占位文本"), false);
  assert.equal(hasEntityLifecycleCoverage(["创建草稿", "提交后生成版本", "运行中更新状态"]), false);
  assert.deepEqual(missingEntityLifecyclePhases(["创建草稿", "提交后生成版本", "运行中更新状态"]), ["terminal"]);
});

test("quality and operations counts come from the shared contract", async () => {
  const { engineeringContract } = await loadEngineeringContract();

  assert.equal(engineeringContract.quality.testingLevelCount, 4);
  assert.equal(engineeringContract.quality.testingEntryCount, 4);
  assert.equal(engineeringContract.quality.testingExitCount, 4);
  assert.equal(engineeringContract.operations.taskAcceptanceCount, 3);
  assert.equal(engineeringContract.operations.taskDoneCount, 3);
});
