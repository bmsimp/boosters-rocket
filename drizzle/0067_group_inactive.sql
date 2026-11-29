ALTER TABLE "club_group" ADD COLUMN "inactive_since" date;--> statement-breakpoint
UPDATE "club_group" SET "inactive_since" = current_date WHERE NOT "active";--> statement-breakpoint
ALTER TABLE "club_group" ADD CONSTRAINT "club_group_inactive_since" CHECK ("club_group"."active" = ("club_group"."inactive_since" is null));
