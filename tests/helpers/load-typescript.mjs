import { readFile } from "node:fs/promises";
import ts from "typescript";
const cache = new Map();
export async function moduleUrl(url) {
  const key = url.href;
  if (cache.has(key)) return cache.get(key);
  const source = await readFile(url, "utf8");
  let output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const match of [...output.matchAll(/from ["'](\.[^"']+)["']/g)]) {
    const dependency = new URL(match[1] + (match[1].endsWith(".ts") ? "" : ".ts"), url);
    const resolved = await moduleUrl(dependency);
    output = output.replace(match[0], `from "${resolved}"`);
  }
  const result = `data:text/javascript;base64,${Buffer.from(output).toString("base64")}`;
  cache.set(key, result);
  return result;
}
export async function loadTypeScript(url) { return import(await moduleUrl(url)); }
