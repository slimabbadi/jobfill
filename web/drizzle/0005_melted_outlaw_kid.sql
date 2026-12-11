-- Emails read before the cache existed are downloaded again, once, to fill it.
INSERT INTO "gmail_messages" ("id") SELECT "id" FROM "checked_emails" ON CONFLICT DO NOTHING;--> statement-breakpoint
DROP TABLE "checked_emails" CASCADE;