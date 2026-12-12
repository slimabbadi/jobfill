CREATE TABLE "job_activities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" text NOT NULL,
	"kind" text NOT NULL,
	"day" date NOT NULL,
	"time" text,
	"notes" text DEFAULT '' NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_activities" ADD CONSTRAINT "job_activities_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_activities_due" ON "job_activities" USING btree ("day") WHERE "job_activities"."completed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "job_activities_job" ON "job_activities" USING btree ("job_id");