CREATE TABLE `task_events` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`actor_name` text NOT NULL,
	`type` text NOT NULL,
	`body` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `task_events_task_created_idx` ON `task_events` (`task_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`summary` text NOT NULL,
	`code_url` text NOT NULL,
	`code_revision` text NOT NULL,
	`dataset_url` text NOT NULL,
	`dataset_revision` text NOT NULL,
	`environment` text NOT NULL,
	`command` text NOT NULL,
	`gpu_type` text NOT NULL,
	`gpu_count` integer NOT NULL,
	`vram_gb` integer NOT NULL,
	`estimated_hours` real NOT NULL,
	`max_hours` real NOT NULL,
	`deadline` text,
	`result_requirement` text NOT NULL,
	`owner_id` text NOT NULL,
	`owner_name` text NOT NULL,
	`assignee_id` text,
	`assignee_name` text,
	`status` text DEFAULT 'open' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`result_url` text,
	`result_note` text,
	`version` integer DEFAULT 0 NOT NULL,
	`mutation_id` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tasks_status_created_idx` ON `tasks` (`status`,`created_at`);