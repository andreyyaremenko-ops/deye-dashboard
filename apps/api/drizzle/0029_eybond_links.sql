CREATE TABLE "eybond_links" (
	"device_id" text PRIMARY KEY NOT NULL,
	"wanted" text,
	"wanted_until" timestamp with time zone,
	"prev_server" text,
	"error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "eybond_links" ADD CONSTRAINT "eybond_links_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;