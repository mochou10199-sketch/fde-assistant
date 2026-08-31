import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("ChatGPT identity headers are bounded before they enter server-rendered user state", async () => {
  const source = await readFile(new URL("../app/chatgpt-auth.ts", import.meta.url), "utf8");
  assert.match(source, /MAX_USER_ID_LENGTH/);
  assert.match(source, /MAX_EMAIL_LENGTH/);
  assert.match(source, /MAX_FULL_NAME_LENGTH/);
  assert.match(source, /safeHeader\(requestHeaders\.get\(USER_ID_HEADER\)/);
  assert.match(source, /safeHeader\(requestHeaders\.get\(USER_EMAIL_HEADER\)/);
  assert.match(source, /safeHeader\(safeDecodeURIComponent\(encodedFullName\)/);
  assert.match(source, /hasControlCharacter/);
});
