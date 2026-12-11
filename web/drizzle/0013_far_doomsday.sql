CREATE TABLE "waitlist_signups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"locale" text NOT NULL,
	"consent_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	CONSTRAINT "waitlist_signups_email_normalized" CHECK ("waitlist_signups"."email" = lower(btrim("waitlist_signups"."email"))),
	CONSTRAINT "waitlist_signups_locale" CHECK ("waitlist_signups"."locale" in ('de', 'en'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "waitlist_signups_email" ON "waitlist_signups" USING btree ("email");