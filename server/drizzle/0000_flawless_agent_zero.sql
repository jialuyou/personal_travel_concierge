CREATE TYPE "public"."cabin" AS ENUM('Y', 'W', 'J', 'F');--> statement-breakpoint
CREATE TYPE "public"."change_kind" AS ENUM('new', 'cheaper', 'more_seats', 'better_cabin', 'gone');--> statement-breakpoint
CREATE TYPE "public"."run_status" AS ENUM('running', 'succeeded', 'failed', 'skipped_quota');--> statement-breakpoint
CREATE TABLE "cash_baselines" (
	"origin" text NOT NULL,
	"destination" text NOT NULL,
	"cabin" "cabin" NOT NULL,
	"price_usd" integer NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_baselines_origin_destination_cabin_pk" PRIMARY KEY("origin","destination","cabin")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"user_id" uuid,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "notification_channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"run_id" uuid,
	"channel_type" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"summary_model" text,
	"offer_change_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offer_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"search_job_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"kind" "change_kind" NOT NULL,
	"previous_mileage" integer,
	"new_mileage" integer,
	"previous_seats" integer,
	"new_seats" integer,
	"score" integer,
	"score_factors" jsonb,
	"notified_at" timestamp with time zone,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fingerprint" text NOT NULL,
	"provider" text NOT NULL,
	"provider_record_id" text,
	"program" text NOT NULL,
	"origin" text NOT NULL,
	"destination" text NOT NULL,
	"flight_date" date NOT NULL,
	"cabin" "cabin" NOT NULL,
	"mileage_cost" integer NOT NULL,
	"taxes_cents" integer DEFAULT 0 NOT NULL,
	"remaining_seats" integer DEFAULT 0 NOT NULL,
	"direct" boolean DEFAULT false NOT NULL,
	"airlines" text[] DEFAULT '{}' NOT NULL,
	"fidelity" text DEFAULT 'itinerary' NOT NULL,
	"fare_label" text,
	"provider_last_seen" timestamp with time zone,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"disappeared_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"home_airports" text[] DEFAULT '{}' NOT NULL,
	"home_regions" text[] DEFAULT '{}' NOT NULL,
	"destination_airports" text[] DEFAULT '{}' NOT NULL,
	"destination_regions" text[] DEFAULT '{}' NOT NULL,
	"cabins" "cabin"[] DEFAULT '{"J","F"}' NOT NULL,
	"programs" text[] DEFAULT '{}' NOT NULL,
	"date_windows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"default_schedule" text DEFAULT '0 * * * *' NOT NULL,
	"min_score" integer DEFAULT 0 NOT NULL,
	"cooldown_hours" integer DEFAULT 24 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_quota" (
	"provider" text NOT NULL,
	"utc_day" date NOT NULL,
	"calls_used" integer DEFAULT 0 NOT NULL,
	"remaining_reported" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_quota_provider_utc_day_pk" PRIMARY KEY("provider","utc_day")
);
--> statement-breakpoint
CREATE TABLE "route_stats" (
	"origin" text NOT NULL,
	"destination" text NOT NULL,
	"cabin" "cabin" NOT NULL,
	"program" text NOT NULL,
	"min_mileage" integer NOT NULL,
	"p10_mileage" integer NOT NULL,
	"p50_mileage" integer NOT NULL,
	"sample_count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "route_stats_origin_destination_cabin_program_pk" PRIMARY KEY("origin","destination","cabin","program")
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"search_job_id" uuid NOT NULL,
	"agent_id" text NOT NULL,
	"status" "run_status" DEFAULT 'running' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"provider_calls_used" integer DEFAULT 0 NOT NULL,
	"offers_seen" integer DEFAULT 0 NOT NULL,
	"changes_detected" integer DEFAULT 0 NOT NULL,
	"notifications_sent" integer DEFAULT 0 NOT NULL,
	"problems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "search_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"origin_airports" text[],
	"origin_regions" text[],
	"destination_airports" text[],
	"destination_regions" text[],
	"cabins" "cabin"[],
	"programs" text[],
	"date_windows" jsonb,
	"schedule" text,
	"min_score" integer,
	"cooldown_hours" integer,
	"last_run_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"display_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_changes" ADD CONSTRAINT "offer_changes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_changes" ADD CONSTRAINT "offer_changes_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_changes" ADD CONSTRAINT "offer_changes_search_job_id_search_jobs_id_fk" FOREIGN KEY ("search_job_id") REFERENCES "public"."search_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_changes" ADD CONSTRAINT "offer_changes_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preferences" ADD CONSTRAINT "preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_search_job_id_search_jobs_id_fk" FOREIGN KEY ("search_job_id") REFERENCES "public"."search_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_jobs" ADD CONSTRAINT "search_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "events_unprocessed_idx" ON "events" USING btree ("processed_at","occurred_at");--> statement-breakpoint
CREATE INDEX "events_type_idx" ON "events" USING btree ("type","occurred_at");--> statement-breakpoint
CREATE INDEX "notification_channels_user_idx" ON "notification_channels" USING btree ("user_id","enabled");--> statement-breakpoint
CREATE INDEX "notifications_user_sent_idx" ON "notifications" USING btree ("user_id","sent_at");--> statement-breakpoint
CREATE INDEX "offer_changes_run_idx" ON "offer_changes" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "offer_changes_offer_detected_idx" ON "offer_changes" USING btree ("offer_id","detected_at");--> statement-breakpoint
CREATE INDEX "offer_changes_user_score_idx" ON "offer_changes" USING btree ("user_id","score");--> statement-breakpoint
CREATE UNIQUE INDEX "offers_fingerprint_idx" ON "offers" USING btree ("fingerprint");--> statement-breakpoint
CREATE INDEX "offers_route_idx" ON "offers" USING btree ("origin","destination","cabin");--> statement-breakpoint
CREATE INDEX "offers_flight_date_idx" ON "offers" USING btree ("flight_date");--> statement-breakpoint
CREATE INDEX "runs_job_started_idx" ON "runs" USING btree ("search_job_id","started_at");--> statement-breakpoint
CREATE INDEX "search_jobs_user_enabled_idx" ON "search_jobs" USING btree ("user_id","enabled");