CREATE TABLE "app_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"judge" text DEFAULT 'words' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "emails" ADD COLUMN "judged_by" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "emails" ADD COLUMN "confidence" real;--> statement-breakpoint
ALTER TABLE "emails" ADD COLUMN "reason" text DEFAULT '' NOT NULL;