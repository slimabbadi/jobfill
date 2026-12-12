DROP INDEX "status_events_job";--> statement-breakpoint
CREATE INDEX "jobs_applied" ON "jobs" USING btree ("applied_at") WHERE "jobs"."deleted_at" IS NULL AND "jobs"."applied_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "jobs_company" ON "jobs" USING btree ("company") WHERE "jobs"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "status_events_job_at" ON "status_events" USING btree ("job_id","at","id");