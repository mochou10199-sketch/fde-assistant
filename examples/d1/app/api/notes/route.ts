import { desc } from "drizzle-orm";
import { getDb } from "../../../../../db";
import { authenticationFailure, crossOriginFailure, isJsonObject, jsonResponse, MAX_ASK_BODY_BYTES, rateLimitFailure, readJsonBody } from "../../../../../app/lib/request-security";
import { notes } from "../../../db/schema";

const MAX_NOTE_TITLE_LENGTH = 200;
const MAX_NOTE_CONTENT_LENGTH = 16_000;

function routeGuard(request: Request, bucket: string) {
  const originError = crossOriginFailure(request);
  if (originError) return originError;
  const authError = authenticationFailure(request);
  if (authError) return authError;
  return rateLimitFailure(request, bucket, 60);
}

export async function GET(request: Request) {
  const guard = await routeGuard(request, "example-notes-read");
  if (guard) return guard;
  try {
    const db = getDb();
    const rows = await db
      .select()
      .from(notes)
      .orderBy(desc(notes.createdAt), desc(notes.id))
      .limit(20);

    return jsonResponse({ notes: rows });
  } catch (error) {
    void error;
    return jsonResponse({ error: "暂时无法读取笔记，请稍后重试。" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const guard = await routeGuard(request, "example-notes-write");
  if (guard) return guard;
  const parsed = await readJsonBody<unknown>(request, MAX_ASK_BODY_BYTES);
  if ("response" in parsed) return parsed.response;
  if (!isJsonObject(parsed.body)) {
    return jsonResponse({ error: "请求体必须是 JSON 对象。" }, { status: 400 });
  }
  try {
    const payload = parsed.body as { title?: unknown; content?: unknown };
    const title = typeof payload.title === "string" ? payload.title.trim() : "";
    const content = typeof payload.content === "string" ? payload.content.trim() : "";

    if (!title) {
      return jsonResponse({ error: "title is required" }, { status: 400 });
    }
    if (title.length > MAX_NOTE_TITLE_LENGTH || content.length > MAX_NOTE_CONTENT_LENGTH) {
      return jsonResponse({ error: "title 或 content 超出长度限制。" }, { status: 400 });
    }

    const db = getDb();
    const [note] = await db.insert(notes).values({ title, content }).returning();
    return jsonResponse({ note }, { status: 201 });
  } catch (error) {
    void error;
    return jsonResponse({ error: "暂时无法保存笔记，请稍后重试。" }, { status: 500 });
  }
}
