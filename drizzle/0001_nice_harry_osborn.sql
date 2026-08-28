PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_generation_jobs` (
	`generation_id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`idea` text NOT NULL,
	`model` text NOT NULL,
	`next_batch` integer DEFAULT 0 NOT NULL,
	`checkpoint_json` text NOT NULL,
	`project_json` text,
	`status` text NOT NULL,
	`error_text` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_generation_jobs`("generation_id", "owner_id", "idea", "model", "next_batch", "checkpoint_json", "project_json", "status", "error_text", "created_at", "updated_at") SELECT "generation_id", "owner_id", "idea", "model", "next_batch", "checkpoint_json", "project_json", "status", "error_text", "created_at", "updated_at" FROM `generation_jobs`;--> statement-breakpoint
DROP TABLE `generation_jobs`;--> statement-breakpoint
ALTER TABLE `__new_generation_jobs` RENAME TO `generation_jobs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;