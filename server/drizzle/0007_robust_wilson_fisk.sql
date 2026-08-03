CREATE TABLE "cash_sightings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"watch_id" uuid NOT NULL,
	"origin" text NOT NULL,
	"destination" text NOT NULL,
	"flight_date" date NOT NULL,
	"cabin" "cabin" NOT NULL,
	"signature" text NOT NULL,
	"price_cents" integer NOT NULL,
	"stops" integer NOT NULL,
	"connections" text[] DEFAULT '{}' NOT NULL,
	"depart_at" text NOT NULL,
	"arrive_at" text,
	"fare_name" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notified_at" timestamp with time zone,
	"notified_price_cents" integer
);
--> statement-breakpoint
CREATE TABLE "cash_watches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"origin" text NOT NULL,
	"destination" text NOT NULL,
	"max_stops" integer DEFAULT 9 NOT NULL,
	"date_windows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"schedule" text NOT NULL,
	"last_run_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cash_sightings" ADD CONSTRAINT "cash_sightings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_sightings" ADD CONSTRAINT "cash_sightings_watch_id_cash_watches_id_fk" FOREIGN KEY ("watch_id") REFERENCES "public"."cash_watches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_watches" ADD CONSTRAINT "cash_watches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cash_sightings_identity_idx" ON "cash_sightings" USING btree ("user_id","origin","destination","flight_date","cabin","signature");--> statement-breakpoint
CREATE INDEX "cash_sightings_watch_idx" ON "cash_sightings" USING btree ("watch_id","flight_date");--> statement-breakpoint
CREATE INDEX "cash_watches_user_idx" ON "cash_watches" USING btree ("user_id","enabled");