CREATE TABLE `upstream_oauth` (
	`upstream_id` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'signed_out' NOT NULL,
	`client_enc` text,
	`tokens_enc` text,
	`pending_enc` text,
	`server` text,
	`expires_at` integer,
	`retries` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`upstream_id`) REFERENCES `upstream`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `upstream` ADD `auth_type` text DEFAULT 'token' NOT NULL;