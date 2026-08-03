ALTER TABLE "preferences" ADD COLUMN "direct_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "preferences" ADD COLUMN "saver_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "search_jobs" ADD COLUMN "direct_only" boolean;--> statement-breakpoint
ALTER TABLE "search_jobs" ADD COLUMN "saver_only" boolean;