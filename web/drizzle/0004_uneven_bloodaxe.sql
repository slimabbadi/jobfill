CREATE TABLE "gmail_account" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"refresh_token" text NOT NULL,
	"listed_until" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"paused_until" timestamp with time zone,
	"problem" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gmail_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"from" text DEFAULT '' NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"received_at" timestamp with time zone,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fetched_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "gmail_messages_queue" ON "gmail_messages" USING btree ("fetched_at","queued_at");