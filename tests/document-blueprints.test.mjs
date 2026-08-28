import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

async function loadBlueprintModule() {
  const source = await readFile(new URL("../app/lib/document-blueprints.ts", import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

test("document blueprints deterministically define 12 unique document contracts", async () => {
  const { documentBlueprints } = await loadBlueprintModule();
  assert.equal(documentBlueprints.length, 12);
  assert.equal(new Set(documentBlueprints.map((item) => item.id)).size, 12);
  assert.equal(new Set(documentBlueprints.map((item) => item.type)).size, 12);
  assert.ok(documentBlueprints.every((item) => item.sectionHeadings.length === 5));
  assert.ok(documentBlueprints.flatMap((item) => item.sectionHeadings).every((heading) => heading.length >= 2));
  assert.ok(documentBlueprints.flatMap((item) => item.sectionHeadings).some((heading) => heading.length === 2), "合法的两字工程标题必须得到支持");
});

test("registry materialization keeps the blueprint immutable and merges only semantic fields", async () => {
  const { createDocumentRegistry, documentBlueprints } = await loadBlueprintModule();
  const briefs = documentBlueprints.map((item, index) => ({
    id: item.id,
    audience: `第 ${index + 1} 类文档评审人员`,
    purpose: `结合当前项目说明第 ${index + 1} 类工程决策和验证边界`,
    inputs: ["已通过校验的项目检查点"],
    outputs: ["可评审且可追踪的工程说明"],
  }));
  const registry = createDocumentRegistry(briefs);

  assert.deepEqual(registry.map(({ id, title, type }) => ({ id, title, type })), documentBlueprints.map(({ id, title, type }) => ({ id, title, type })));
  assert.deepEqual(registry[1].sectionHeadings, documentBlueprints[1].sectionHeadings);
  assert.equal(registry[1].sectionHeadings[0], "角色");
  assert.equal(registry[0].version, "0.1.0");
  assert.equal(registry[0].status, "to_confirm");
  assert.throws(() => createDocumentRegistry(briefs.slice(1)), /DOC-001/);
});
