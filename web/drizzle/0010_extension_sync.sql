CREATE SEQUENCE "public"."job_sync_revision" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "device_tokens" (
	"id" text PRIMARY KEY NOT NULL,
	"hash" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "device_tokens_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
CREATE TABLE "job_aliases" (
	"id" text PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "revision" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "job_aliases" ADD CONSTRAINT "job_aliases_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_revision" ON "jobs" USING btree ("revision");--> statement-breakpoint
UPDATE "jobs" SET "revision" = nextval('job_sync_revision');--> statement-breakpoint
CREATE FUNCTION jobfill_revise_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.revision := nextval('job_sync_revision');
  PERFORM pg_notify('jobfill_changed', '');
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER jobfill_revise_job BEFORE INSERT OR UPDATE ON jobs
FOR EACH ROW EXECUTE FUNCTION jobfill_revise_job();
