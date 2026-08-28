CREATE TABLE `generation_jobs` (
	`generation_id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`idea` text NOT NULL,
	`model` text NOT NULL,
	`next_batch` integer DEFAULT 0 NOT NULL,
	`checkpoint_json` text NOT NULL,
	`project_json` text,
	`status` text NOT NULL,
	`error_text` text,
	`created_at` text DEFAULT 'CURRENT_TIMESTAMP' NOT NULL,
	`updated_at` text DEFAULT 'CURRENT_TIMESTAMP' NOT NULL
);
