ALTER TABLE "emails" ADD COLUMN "company" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "emails" ADD COLUMN "role" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "gmail_account" ADD COLUMN "searched_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "gmail_messages" ADD COLUMN "judged_at" timestamp with time zone;