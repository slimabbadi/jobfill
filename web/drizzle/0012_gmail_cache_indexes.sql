CREATE INDEX "gmail_messages_received" ON "gmail_messages" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "gmail_messages_discovery" ON "gmail_messages" USING btree ("received_at" DESC NULLS FIRST) WHERE "gmail_messages"."fetched_at" IS NOT NULL AND "gmail_messages"."judged_at" IS NULL;
