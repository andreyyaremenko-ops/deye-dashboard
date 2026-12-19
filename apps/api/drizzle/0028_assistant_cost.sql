ALTER TABLE "assistant_sessions" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "assistant_sessions" ADD COLUMN "usage" jsonb;--> statement-breakpoint
ALTER TABLE "assistant_sessions" ADD COLUMN "cost_micros" bigint;