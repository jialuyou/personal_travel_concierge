CREATE TABLE "health_alarms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"source" text NOT NULL,
	"subject_id" text NOT NULL,
	"label" text NOT NULL,
	"signature" text NOT NULL,
	"problems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fatal" boolean DEFAULT false NOT NULL,
	"broken_since" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notified_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "health_alarms" ADD CONSTRAINT "health_alarms_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "health_alarms_subject_idx" ON "health_alarms" USING btree ("user_id","source","subject_id");