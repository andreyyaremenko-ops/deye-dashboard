CREATE TABLE "power_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"device_id" text NOT NULL,
	"tuya_device_id" text NOT NULL,
	"tuya_name" text DEFAULT '' NOT NULL,
	"code" text DEFAULT 'switch_1' NOT NULL,
	"trigger" text NOT NULL,
	"soc_below" integer,
	"delay_s" integer DEFAULT 30 NOT NULL,
	"restore" boolean DEFAULT true NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"state" text DEFAULT 'normal' NOT NULL,
	"last_action_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tuya_accounts" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"region" text NOT NULL,
	"access_id" text NOT NULL,
	"access_secret" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "power_rules" ADD CONSTRAINT "power_rules_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "power_rules" ADD CONSTRAINT "power_rules_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tuya_accounts" ADD CONSTRAINT "tuya_accounts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "power_rules_org_idx" ON "power_rules" USING btree ("org_id");