CREATE TABLE `identities` (
	`id` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`recovery_hash` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `identities_recovery_hash_unique` ON `identities` (`recovery_hash`);--> statement-breakpoint
CREATE TABLE `identity_rate_limits` (
	`key` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`reset_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `identity_rate_limits_expiry_idx` ON `identity_rate_limits` (`reset_at`);--> statement-breakpoint
CREATE TABLE `identity_sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `identities`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `identity_sessions_user_idx` ON `identity_sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `identity_sessions_expiry_idx` ON `identity_sessions` (`expires_at`);