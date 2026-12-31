ALTER TABLE `event_occurrences` ADD `tags` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `events` ADD `tags` text DEFAULT '[]' NOT NULL;