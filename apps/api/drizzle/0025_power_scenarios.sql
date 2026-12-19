CREATE TABLE "power_scenarios" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"device_id" text,
	"conditions" jsonb NOT NULL,
	"targets" jsonb NOT NULL,
	"turn_on" boolean NOT NULL,
	"revert" boolean DEFAULT true NOT NULL,
	"delay_s" integer DEFAULT 30 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"state" text DEFAULT 'idle' NOT NULL,
	"last_action_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- правила етапу 1 (одна умова -> вимкнути одну розетку) стають сценаріями; стан shed = «ми вимкнули» -> active
INSERT INTO "power_scenarios" ("org_id", "name", "device_id", "conditions", "targets", "turn_on", "revert", "delay_s", "enabled", "state", "last_action_at", "last_error", "created_at")
SELECT "org_id",
  CASE WHEN "tuya_name" <> '' THEN "tuya_name" ELSE "tuya_device_id" END || CASE WHEN "trigger" = 'grid_down' THEN ': зникла мережа' ELSE ': низький заряд' END,
  "device_id",
  CASE WHEN "trigger" = 'grid_down' THEN jsonb_build_array(jsonb_build_object('t', 'grid', 'down', true))
       ELSE jsonb_build_array(jsonb_build_object('t', 'soc', 'op', 'lt', 'v', COALESCE("soc_below", 30))) END,
  jsonb_build_array(jsonb_build_object('tuyaDeviceId', "tuya_device_id", 'code', "code", 'name', "tuya_name")),
  false, "restore", "delay_s", "enabled",
  CASE WHEN "state" = 'shed' THEN 'active' ELSE 'idle' END,
  "last_action_at", "last_error", "created_at"
FROM "power_rules";--> statement-breakpoint
DROP TABLE "power_rules" CASCADE;--> statement-breakpoint
ALTER TABLE "power_scenarios" ADD CONSTRAINT "power_scenarios_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "power_scenarios" ADD CONSTRAINT "power_scenarios_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "power_scenarios_org_idx" ON "power_scenarios" USING btree ("org_id");