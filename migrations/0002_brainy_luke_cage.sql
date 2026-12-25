CREATE TABLE `call_log` (
	`id` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`client_id` text,
	`app_name` text,
	`upstream_id` text,
	`server_name` text,
	`tool` text NOT NULL,
	`outcome` text NOT NULL,
	`ms` integer NOT NULL,
	`input_enc` text,
	`output_enc` text,
	`size` integer GENERATED ALWAYS AS (200
      + length(cast(id as blob)) + length(cast(tool as blob)) + length(cast(outcome as blob))
      + coalesce(length(cast(client_id as blob)), 0) + coalesce(length(cast(app_name as blob)), 0)
      + coalesce(length(cast(upstream_id as blob)), 0) + coalesce(length(cast(server_name as blob)), 0)
      + coalesce(length(cast(input_enc as blob)), 0) + coalesce(length(cast(output_enc as blob)), 0)) STORED NOT NULL
);
--> statement-breakpoint
CREATE INDEX `call_log_at` ON `call_log` (`at`,`id`);--> statement-breakpoint
CREATE INDEX `call_log_client` ON `call_log` (`client_id`,`at`,`id`);--> statement-breakpoint
CREATE INDEX `call_log_upstream` ON `call_log` (`upstream_id`,`at`,`id`);--> statement-breakpoint
CREATE TABLE `call_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`record` integer NOT NULL,
	`details` integer NOT NULL,
	`days` integer,
	`max_calls` integer DEFAULT 100000,
	`max_megabytes` integer DEFAULT 100,
	`detail_kilobytes` integer DEFAULT 32 NOT NULL,
	CONSTRAINT "single_settings" CHECK("call_settings"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `call_usage` (
	`id` integer PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`bytes` integer NOT NULL,
	`trim_count` integer DEFAULT 0 NOT NULL,
	CONSTRAINT "single_usage" CHECK("call_usage"."id" = 1)
);
