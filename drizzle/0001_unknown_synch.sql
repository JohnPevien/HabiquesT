ALTER TABLE "app_public"."habits" ADD COLUMN "schedule_history" jsonb;--> statement-breakpoint
ALTER TABLE "app_public"."habits" ADD COLUMN "archived_at" text;--> statement-breakpoint
ALTER TABLE "app_public"."occurrences" ADD COLUMN "xp_points" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app_public"."tasks" ADD COLUMN "xp_points" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Freeze legacy awarded XP at migration-time effort (5/10/20) so later
-- effort edits can never change points that were already earned.
UPDATE "app_public"."tasks" SET "xp_points" = CASE "effort" WHEN 'small' THEN 5 WHEN 'major' THEN 20 ELSE 10 END WHERE "xp_awarded" AND "xp_points" = 0;--> statement-breakpoint
UPDATE "app_public"."occurrences" SET "xp_points" = CASE "habits"."effort" WHEN 'small' THEN 5 WHEN 'major' THEN 20 ELSE 10 END FROM "app_public"."habits" WHERE "habits"."id" = "occurrences"."habit_id" AND "occurrences"."xp_awarded" AND "occurrences"."xp_points" = 0;