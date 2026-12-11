CREATE TABLE "checked_emails" (
	"id" text PRIMARY KEY NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Emails stored before this table existed count as read.
INSERT INTO "checked_emails" ("id") SELECT "id" FROM "emails" ON CONFLICT DO NOTHING;
