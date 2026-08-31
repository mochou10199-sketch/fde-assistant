-- Keep the most recently updated job when an older deployment already has
-- duplicate running jobs for one user. This makes the following unique index
-- safe to apply to existing D1 data instead of failing the whole migration.
UPDATE `generation_jobs`
SET `status` = 'failed',
    `error_text` = '检测到并发生成任务，已保留最新检查点；请从该任务继续。',
    `active_batch` = NULL,
    `active_token` = NULL,
    `active_started_at` = NULL,
    `updated_at` = CURRENT_TIMESTAMP
WHERE `status` = 'running'
  AND EXISTS (
    SELECT 1
    FROM `generation_jobs` AS newer
    WHERE newer.`owner_id` = `generation_jobs`.`owner_id`
      AND newer.`status` = 'running'
      AND (
        newer.`updated_at` > `generation_jobs`.`updated_at`
        OR (newer.`updated_at` = `generation_jobs`.`updated_at` AND newer.`generation_id` > `generation_jobs`.`generation_id`)
      )
  );
--> statement-breakpoint
CREATE UNIQUE INDEX `generation_jobs_one_running_per_owner_idx` ON `generation_jobs` (`owner_id`) WHERE "generation_jobs"."status" = 'running';
