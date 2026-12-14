import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("local production start protects proxy and early internal responses", async () => {
  const [script, viteConfig, packageJson] = await Promise.all([
    readFile(new URL("../scripts/start-secure.mjs", import.meta.url), "utf8"),
    readFile(new URL("../vite.config.ts", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  assert.match(JSON.parse(packageJson).scripts.start, /start-secure\.mjs/);
  for (const source of [script, viteConfig]) {
    assert.match(source, /X-Content-Type-Options/);
    assert.match(source, /Content-Security-Policy/);
    assert.match(source, /X-Frame-Options/);
  }
  assert.match(script, /redirect: "error"/);
  assert.match(script, /127\.0\.0\.1/);
  assert.match(script, /FDE_TRUSTED_PROXY/);
  assert.match(script, /x-fde-original-host/);
  assert.match(script, /x-fde-local-client/);
  assert.match(script, /oai-authenticated-user-id/);
  assert.match(script, /transfer-encoding/);
  assert.match(script, /readOption\(\["--hostname", "-H"\], "127\.0\.0\.1"\)/);
  assert.match(script, /Bad Gateway/);
});
