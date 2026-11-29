CREATE TABLE "club_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"series_id" uuid NOT NULL,
	"title" text NOT NULL,
	"kind" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"all_day" boolean NOT NULL,
	"starts_at" time,
	"ends_at" time,
	"place" text DEFAULT '' NOT NULL,
	"details" text DEFAULT '' NOT NULL,
	"audience" text DEFAULT 'everyone' NOT NULL,
	"staff_note" text DEFAULT '' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_words" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "club_event_days" CHECK ("club_event"."ends_on" >= "club_event"."starts_on"),
	CONSTRAINT "club_event_times" CHECK (("club_event"."all_day" and "club_event"."starts_at" is null and "club_event"."ends_at" is null) or (not "club_event"."all_day" and "club_event"."starts_at" is not null and "club_event"."ends_at" is not null)),
	CONSTRAINT "club_event_one_day_ends_after_start" CHECK ("club_event"."all_day" or "club_event"."ends_on" > "club_event"."starts_on" or "club_event"."ends_at" > "club_event"."starts_at"),
	CONSTRAINT "club_event_title_length" CHECK (char_length("club_event"."title") between 1 and 120),
	CONSTRAINT "club_event_cancelled_together" CHECK (("club_event"."cancelled_at" is null) = ("club_event"."cancelled_by" is null) and ("club_event"."cancel_words" is null or "club_event"."cancelled_at" is not null)),
	CONSTRAINT "club_event_revision" CHECK ("club_event"."revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE "club_event_group" (
	"event_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "club_group" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "club_group_name_length" CHECK (char_length("club_group"."name") between 1 and 60)
);
--> statement-breakpoint
CREATE TABLE "club_group_member" (
	"group_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"added_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "club_event" ADD CONSTRAINT "club_event_cancelled_by_staff_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_event" ADD CONSTRAINT "club_event_created_by_staff_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_event_group" ADD CONSTRAINT "club_event_group_event_id_club_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."club_event"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_event_group" ADD CONSTRAINT "club_event_group_group_id_club_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."club_group"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_group_member" ADD CONSTRAINT "club_group_member_group_id_club_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."club_group"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_group_member" ADD CONSTRAINT "club_group_member_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_group_member" ADD CONSTRAINT "club_group_member_added_by_staff_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "club_event_starts_on_ix" ON "club_event" USING btree ("starts_on");--> statement-breakpoint
CREATE INDEX "club_event_series_ix" ON "club_event" USING btree ("series_id","starts_on");--> statement-breakpoint
CREATE UNIQUE INDEX "club_event_group_uq" ON "club_event_group" USING btree ("event_id","group_id");--> statement-breakpoint
CREATE INDEX "club_event_group_group_ix" ON "club_event_group" USING btree ("group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "club_group_member_uq" ON "club_group_member" USING btree ("group_id","student_id");--> statement-breakpoint
CREATE INDEX "club_group_member_student_ix" ON "club_group_member" USING btree ("student_id");