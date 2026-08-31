import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the bundled D1 example route is safe before it is ever enabled", async () => {
  const source = await readFile(new URL("../examples/d1/app/api/notes/route.ts", import.meta.url), "utf8");
  assert.match(source, /crossOriginFailure/);
  assert.match(source, /authenticationFailure/);
  assert.match(source, /rateLimitFailure/);
  assert.match(source, /readJsonBody<unknown>\(request, MAX_ASK_BODY_BYTES\)/);
  assert.match(source, /MAX_NOTE_TITLE_LENGTH/);
  assert.match(source, /MAX_NOTE_CONTENT_LENGTH/);
  assert.doesNotMatch(source, /request\.json\(\)/);
  assert.doesNotMatch(source, /error: toRouteErrorMessage/);
});
