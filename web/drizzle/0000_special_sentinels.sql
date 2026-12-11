CREATE TABLE "emails" (
	"id" text PRIMARY KEY NOT NULL,
	"from" text NOT NULL,
	"subject" text NOT NULL,
	"excerpt" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"confidence" real NOT NULL,
	"job_id" text,
	"state" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"company" text NOT NULL,
	"title" text NOT NULL,
	"location" text NOT NULL,
	"url" text NOT NULL,
	"url_key" text NOT NULL,
	"source" text NOT NULL,
	"status" text NOT NULL,
	"notes" text NOT NULL,
	"applied_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "status_events" (
	"id" text PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL,
	"status" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "emails" ADD CONSTRAINT "emails_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_events" ADD CONSTRAINT "status_events_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "emails_state" ON "emails" USING btree ("state");--> statement-breakpoint
CREATE INDEX "emails_job" ON "emails" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "status_events_job" ON "status_events" USING btree ("job_id");