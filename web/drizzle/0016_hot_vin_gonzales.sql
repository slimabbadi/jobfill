CREATE TABLE "superseded_status_events" (
	"job_id" text NOT NULL,
	"status" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "superseded_status_events_job_id_status_at_pk" PRIMARY KEY("job_id","status","at")
);
--> statement-breakpoint
ALTER TABLE "superseded_status_events" ADD CONSTRAINT "superseded_status_events_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;