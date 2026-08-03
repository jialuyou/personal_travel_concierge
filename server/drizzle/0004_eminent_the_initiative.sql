ALTER TABLE "preferences" ADD COLUMN "max_stops" integer DEFAULT 9 NOT NULL;--> statement-breakpoint
ALTER TABLE "search_jobs" ADD COLUMN "max_stops" integer;