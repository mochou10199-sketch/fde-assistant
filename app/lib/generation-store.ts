import { isProductionRuntime } from "./request-security";

export type GenerationJobStatus = "running" | "paused" | "failed" | "succeeded";

export type GenerationJob = {
  generationId: string;
  ownerId: string;
  idea: string;
  model: string;
  nextBatch: number;
  checkpoint: Record<string, unknown>;
  project: Record<string, unknown> | null;
  status: GenerationJobStatus;
  error: string | null;
  activeBatch: number | null;
  activeToken: string | null;
  activeStartedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type GenerationBatchClaim =
  | { status: "claimed"; token: string }
  | { status: "already_complete"; job: GenerationJob }
  | { status: "busy"; job: GenerationJob }
  | { status: "conflict"; job: GenerationJob | null }
  | { status: "unavailable" };

export type GenerationJobRead =
  | { status: "available"; job: GenerationJob | null }
  | { status: "unavailable" };

type GenerationJobRow = {
  generation_id: string;
  owner_id: string;
  idea: string;
  model: string;
  next_batch: number;
  checkpoint_json: string;
  project_json: string | null;
  status: GenerationJobStatus;
  error_text: string | null;
  active_batch: number | null;
  active_token: string | null;
  active_started_at: string | null;
  created_at: string;
  updated_at: string;
};

let schemaReady: Promise<boolean> | null = null;
const maxPersistedJsonBytes = 8 * 1024 * 1024;
const maxGenerationErrorLength = 2_000;
const staleRunningJobMinutes = 10;

function serializedBytes(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

async function getD1(): Promise<D1Database | null> {
  try {
    const workerModule = await import("cloudflare:workers") as unknown as { env?: { DB?: D1Database } };
    const runtimeEnv = workerModule.env;
    return runtimeEnv?.DB ?? null;
  } catch {
    return null;
  }
}

async function ensureSchema(db: D1Database) {
  // Production schema changes must come from the checked-in D1 migrations.
  // Runtime DDL can race across isolates and hide a failed deployment.
  if (isProductionRuntime()) return true;
  if (!schemaReady) {
    schemaReady = (async () => {
      await db.prepare(`
      CREATE TABLE IF NOT EXISTS generation_jobs (
        generation_id TEXT PRIMARY KEY NOT NULL,
        owner_id TEXT NOT NULL,
        idea TEXT NOT NULL,
        model TEXT NOT NULL,
        next_batch INTEGER NOT NULL DEFAULT 0,
        checkpoint_json TEXT NOT NULL,
        project_json TEXT,
        status TEXT NOT NULL,
        error_text TEXT,
        active_batch INTEGER,
        active_token TEXT,
        active_started_at TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `).run();
      // Older local databases may predate the lease columns. Migrations remain
      // the deployment source of truth; these no-op ALTERs keep local upgrades safe.
      for (const column of [
        ["active_batch", "INTEGER"],
        ["active_token", "TEXT"],
        ["active_started_at", "TEXT"],
      ]) {
        await db.prepare(`ALTER TABLE generation_jobs ADD COLUMN ${column[0]} ${column[1]}`).run().catch(() => undefined);
      }
      await db.prepare("CREATE INDEX IF NOT EXISTS generation_jobs_owner_updated_idx ON generation_jobs(owner_id, updated_at DESC)").run();
      await db.prepare(`
        UPDATE generation_jobs
        SET status = 'failed', error_text = '检测到并发生成任务，已保留最新检查点；请从该任务继续。', active_batch = NULL, active_token = NULL, active_started_at = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE status = 'running'
          AND EXISTS (
            SELECT 1 FROM generation_jobs AS newer
            WHERE newer.owner_id = generation_jobs.owner_id
              AND newer.status = 'running'
              AND (newer.updated_at > generation_jobs.updated_at OR (newer.updated_at = generation_jobs.updated_at AND newer.generation_id > generation_jobs.generation_id))
          )
      `).run();
      await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS generation_jobs_one_running_per_owner_idx ON generation_jobs(owner_id) WHERE status = 'running'").run();
      return true;
    })().catch(() => {
      schemaReady = null;
      return false;
    });
  }
  return schemaReady;
}

async function expireStaleRunningJobs(db: D1Database) {
  // Legacy jobs used `running` even between requests. Preserve their checkpoint,
  // but release the owner slot when no batch holds a lease.
  await db.prepare("UPDATE generation_jobs SET status = 'paused' WHERE status = 'running' AND active_batch IS NULL AND active_token IS NULL").run();
  // A request can disappear after claiming a batch (tab close, network loss or
  // an isolate restart). The per-owner partial unique index would otherwise
  // keep that abandoned job in `running` forever and block a new generation.
  // Every model batch has a much shorter request timeout, so ten minutes is a
  // conservative liveness bound rather than a normal execution path.
  await db.prepare(`
    UPDATE generation_jobs
    SET status = 'failed',
        error_text = '生成任务租约已过期，最后一个检查点已保留；请从该任务继续或重新开始。',
        active_batch = NULL,
        active_token = NULL,
        active_started_at = NULL,
        updated_at = CURRENT_TIMESTAMP
    WHERE status = 'running'
      AND updated_at < datetime('now', '-${staleRunningJobMinutes} minutes')
  `).run();
}

function parseJob(row: GenerationJobRow | null): GenerationJob | null {
  if (!row || !row.generation_id || !row.owner_id || !row.idea || !row.model) return null;
  try {
    const checkpoint = JSON.parse(row.checkpoint_json) as unknown;
    const project = row.project_json ? JSON.parse(row.project_json) as unknown : null;
    if (!checkpoint || typeof checkpoint !== "object" || Array.isArray(checkpoint)) return null;
    if (project !== null && (!project || typeof project !== "object" || Array.isArray(project))) return null;
    if (!Number.isInteger(row.next_batch) || !["running", "paused", "failed", "succeeded"].includes(row.status)) return null;
    if (row.active_batch !== null && !Number.isInteger(row.active_batch)) return null;
    return {
      generationId: row.generation_id,
      ownerId: row.owner_id,
      idea: row.idea,
      model: row.model,
      nextBatch: row.next_batch,
      checkpoint: checkpoint as Record<string, unknown>,
      project: project as Record<string, unknown> | null,
      status: row.status,
      error: row.error_text,
      activeBatch: row.active_batch,
      activeToken: row.active_token,
      activeStartedAt: row.active_started_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  } catch {
    return null;
  }
}

export async function readGenerationJob(generationId: string, ownerId: string): Promise<GenerationJobRead> {
  const db = await getD1();
  if (!db || !generationId || !ownerId || !(await ensureSchema(db))) return { status: "unavailable" };
  try {
    await expireStaleRunningJobs(db);
    const row = await db.prepare("SELECT generation_id, owner_id, idea, model, next_batch, checkpoint_json, project_json, status, error_text, active_batch, active_token, active_started_at, created_at, updated_at FROM generation_jobs WHERE generation_id = ? AND owner_id = ? LIMIT 1")
      .bind(generationId, ownerId)
      .first<GenerationJobRow>();
    return { status: "available", job: parseJob(row ?? null) };
  } catch {
    return { status: "unavailable" };
  }
}

export async function getGenerationJob(generationId: string, ownerId: string) {
  const result = await readGenerationJob(generationId, ownerId);
  return result.status === "available" ? result.job : null;
}

export async function findActiveGenerationJob(ownerId: string, excludeGenerationId = "") {
  const db = await getD1();
  if (!db || !ownerId || !(await ensureSchema(db))) return { status: "unavailable" as const, job: null };
  try {
    await expireStaleRunningJobs(db);
    const row = await db.prepare("SELECT generation_id, owner_id, idea, model, next_batch, checkpoint_json, project_json, status, error_text, active_batch, active_token, active_started_at, created_at, updated_at FROM generation_jobs WHERE owner_id = ? AND status = 'running' AND generation_id <> ? AND updated_at > datetime('now', '-10 minutes') ORDER BY updated_at DESC LIMIT 1")
      .bind(ownerId, excludeGenerationId)
      .first<GenerationJobRow>();
    return { status: "available" as const, job: parseJob(row ?? null) };
  } catch {
    return { status: "unavailable" as const, job: null };
  }
}

export async function deleteGenerationJob(generationId: string, ownerId: string) {
  const db = await getD1();
  if (!db || !generationId || !ownerId || !(await ensureSchema(db))) return "unavailable" as const;
  try {
    const result = await db.prepare("DELETE FROM generation_jobs WHERE generation_id = ? AND owner_id = ?").bind(generationId, ownerId).run();
    return (result.meta?.changes ?? 0) > 0 ? "deleted" as const : "not_found" as const;
  } catch {
    return "unavailable" as const;
  }
}

export async function listGenerationJobs(ownerId: string, limit = 20) {
  const db = await getD1();
  if (!db || !ownerId || !(await ensureSchema(db))) return null;
  try {
    await expireStaleRunningJobs(db);
    await db.prepare("DELETE FROM generation_jobs WHERE updated_at < datetime('now', '-30 days')").run();
    const rows = await db.prepare("SELECT generation_id, owner_id, idea, model, next_batch, checkpoint_json, project_json, status, error_text, active_batch, active_token, active_started_at, created_at, updated_at FROM generation_jobs WHERE owner_id = ? ORDER BY updated_at DESC LIMIT ?")
      .bind(ownerId, Math.max(1, Math.min(50, Math.trunc(limit))))
      .all<GenerationJobRow>();
    return (rows.results ?? []).map((row) => parseJob(row)).filter((job): job is GenerationJob => Boolean(job));
  } catch {
    return null;
  }
}

export async function claimGenerationBatch(input: {
  generationId: string;
  ownerId: string;
  idea: string;
  model: string;
  expectedBatch: number;
  checkpoint: Record<string, unknown>;
  allowFailedAuditRewind?: boolean;
}) : Promise<GenerationBatchClaim> {
  const db = await getD1();
  if (!db || !input.generationId || !input.ownerId || !(await ensureSchema(db))) return { status: "unavailable" };
  const token = crypto.randomUUID();
  if (serializedBytes(input.checkpoint) > maxPersistedJsonBytes) return { status: "unavailable" };

  try {
    await db.prepare("DELETE FROM generation_jobs WHERE updated_at < datetime('now', '-30 days')").run();
    await expireStaleRunningJobs(db);
    const inserted = await db.prepare(`
      INSERT INTO generation_jobs (generation_id, owner_id, idea, model, next_batch, checkpoint_json, project_json, status, error_text, active_batch, active_token, active_started_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, 'running', NULL, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(generation_id) DO NOTHING
    `).bind(
      input.generationId,
      input.ownerId,
      input.idea,
      input.model,
      input.expectedBatch,
      JSON.stringify(input.checkpoint),
      input.expectedBatch,
      token,
    ).run();
    if ((inserted.meta?.changes ?? 0) > 0) return { status: "claimed", token };

    const rewound = input.allowFailedAuditRewind
      ? await db.prepare(`
        UPDATE generation_jobs
        SET next_batch = ?, active_batch = ?, active_token = ?, active_started_at = CURRENT_TIMESTAMP, status = 'running', error_text = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE generation_id = ? AND owner_id = ? AND next_batch = ? AND status = 'failed'
          AND (active_batch IS NULL OR active_started_at IS NULL OR active_started_at < datetime('now', '-8 minutes'))
      `).bind(
        input.expectedBatch,
        input.expectedBatch,
        token,
        input.generationId,
        input.ownerId,
        input.expectedBatch + 1,
      ).run()
      : null;
    if ((rewound?.meta?.changes ?? 0) > 0) return { status: "claimed", token };

    const updated = await db.prepare(`
      UPDATE generation_jobs
      SET active_batch = ?, active_token = ?, active_started_at = CURRENT_TIMESTAMP, status = 'running', error_text = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE generation_id = ? AND owner_id = ? AND next_batch = ?
        AND (active_batch IS NULL OR active_started_at IS NULL OR active_started_at < datetime('now', '-8 minutes'))
    `).bind(
      input.expectedBatch,
      token,
      input.generationId,
      input.ownerId,
      input.expectedBatch,
    ).run();
    if ((updated.meta?.changes ?? 0) > 0) return { status: "claimed", token };

    const job = await getGenerationJob(input.generationId, input.ownerId);
    if (!job) return { status: "conflict", job: null };
    if (job.nextBatch > input.expectedBatch) return { status: "already_complete", job };
    if (job.activeBatch === input.expectedBatch && job.activeToken) return { status: "busy", job };
    return { status: "conflict", job };
  } catch {
    // The partial unique index is the authoritative cross-isolate guard for
    // one running job per user. If a concurrent insert hit that constraint,
    // surface the existing job as busy instead of treating it as a storage
    // outage. Other database errors still fail closed as unavailable.
    try {
      const activeRow = await db.prepare("SELECT generation_id, owner_id, idea, model, next_batch, checkpoint_json, project_json, status, error_text, active_batch, active_token, active_started_at, created_at, updated_at FROM generation_jobs WHERE owner_id = ? AND status = 'running' ORDER BY updated_at DESC LIMIT 1")
        .bind(input.ownerId)
        .first<GenerationJobRow>();
      const activeJob = parseJob(activeRow ?? null);
      if (activeJob && activeJob.generationId !== input.generationId) return { status: "busy", job: activeJob };

      const job = await getGenerationJob(input.generationId, input.ownerId);
      if (!job) return { status: "unavailable" };
      if (job.nextBatch > input.expectedBatch) return { status: "already_complete", job };
      if (job.activeBatch === input.expectedBatch && job.activeToken) return { status: "busy", job };
      return { status: "conflict", job };
    } catch {
      // Preserve the unavailable result below when the follow-up read fails.
    }
    return { status: "unavailable" };
  }
}

export async function releaseGenerationBatch(input: {
  generationId: string;
  ownerId: string;
  expectedBatch: number;
  token: string;
  error: string;
}) {
  const db = await getD1();
  if (!db || !input.generationId || !input.ownerId || !input.token || !(await ensureSchema(db))) return false;
  try {
    const result = await db.prepare(`
      UPDATE generation_jobs
      SET status = 'failed', error_text = ?, active_batch = NULL, active_token = NULL, active_started_at = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE generation_id = ? AND owner_id = ? AND next_batch = ? AND active_batch = ? AND active_token = ?
    `).bind(
      input.error.slice(0, maxGenerationErrorLength),
      input.generationId,
      input.ownerId,
      input.expectedBatch,
      input.expectedBatch,
      input.token,
    ).run();
    return (result.meta?.changes ?? 0) > 0;
  } catch {
    return false;
  }
}

export async function saveGenerationJob(job: Omit<GenerationJob, "createdAt" | "updatedAt">, claim?: { expectedBatch: number; token: string }) {
  const db = await getD1();
  if (!db || !job.generationId || !job.ownerId || !(await ensureSchema(db))) return false;
  const checkpointJson = JSON.stringify(job.checkpoint);
  const projectJson = job.project ? JSON.stringify(job.project) : null;
  if (new TextEncoder().encode(checkpointJson).byteLength + (projectJson ? new TextEncoder().encode(projectJson).byteLength : 0) > maxPersistedJsonBytes) return false;
  const error = job.error ? job.error.slice(0, maxGenerationErrorLength) : null;
  try {
    if (claim) {
      const result = await db.prepare(`
        UPDATE generation_jobs
        SET idea = ?, model = ?, next_batch = ?, checkpoint_json = ?, project_json = ?, status = ?, error_text = ?, active_batch = NULL, active_token = NULL, active_started_at = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE generation_id = ? AND owner_id = ? AND next_batch = ? AND active_batch = ? AND active_token = ?
      `).bind(
        job.idea,
        job.model,
        job.nextBatch,
        checkpointJson,
        projectJson,
        job.status,
        error,
        job.generationId,
        job.ownerId,
        claim.expectedBatch,
        claim.expectedBatch,
        claim.token,
      ).run();
      return (result.meta?.changes ?? 0) > 0;
    }

    await db.prepare(`
      INSERT INTO generation_jobs (generation_id, owner_id, idea, model, next_batch, checkpoint_json, project_json, status, error_text, active_batch, active_token, active_started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
      ON CONFLICT(generation_id) DO UPDATE SET
        owner_id = excluded.owner_id,
        idea = excluded.idea,
        model = excluded.model,
        next_batch = excluded.next_batch,
        checkpoint_json = excluded.checkpoint_json,
        project_json = excluded.project_json,
        status = excluded.status,
        error_text = excluded.error_text,
        active_batch = NULL,
        active_token = NULL,
        active_started_at = NULL,
        updated_at = CURRENT_TIMESTAMP
    `).bind(
      job.generationId,
      job.ownerId,
      job.idea,
      job.model,
      job.nextBatch,
      checkpointJson,
      projectJson,
      job.status,
      error,
    ).run();
    return true;
  } catch {
    return false;
  }
}
