CREATE TABLE "job_prep_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"questions" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "follow_up_templates" jsonb;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "posting_text" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "job_prep_notes" ADD CONSTRAINT "job_prep_notes_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_prep_notes_job" ON "job_prep_notes" USING btree ("job_id");