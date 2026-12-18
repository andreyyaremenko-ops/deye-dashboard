ALTER TABLE "screens" ADD COLUMN "notify_token_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "screens_notify_token_idx" ON "screens" USING btree ("notify_token_hash");