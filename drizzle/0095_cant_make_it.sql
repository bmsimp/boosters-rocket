CREATE TABLE "absence_mail" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"to_staff_id" uuid,
	"to_parent_id" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"reason" text,
	"sent_at" timestamp with time zone,
	"next_try_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "absence_mail_to_one" CHECK (("absence_mail"."kind" = 'moved' and "absence_mail"."to_parent_id" is not null and "absence_mail"."to_staff_id" is null) or ("absence_mail"."kind" <> 'moved' and "absence_mail"."to_staff_id" is not null and "absence_mail"."to_parent_id" is null)),
	CONSTRAINT "absence_mail_reason_length" CHECK ("absence_mail"."reason" is null or char_length("absence_mail"."reason") <= 200)
);
--> statement-breakpoint
CREATE TABLE "event_absence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"said_by" uuid NOT NULL,
	"said_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text,
	"day_moved_at" timestamp with time zone,
	CONSTRAINT "event_absence_reason_length" CHECK ("event_absence"."reason" is null or char_length("event_absence"."reason") between 1 and 200),
	CONSTRAINT "event_absence_moved_no_reason" CHECK ("event_absence"."day_moved_at" is null or "event_absence"."reason" is null)
);
--> statement-breakpoint
CREATE TABLE "event_attendance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"came" boolean NOT NULL,
	"marked_by" uuid NOT NULL,
	"marked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "club_event" ADD COLUMN "asks_absence" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "club_event" ADD COLUMN "absence_told_to" uuid;--> statement-breakpoint
ALTER TABLE "absence_mail" ADD CONSTRAINT "absence_mail_event_id_club_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."club_event"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_mail" ADD CONSTRAINT "absence_mail_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_mail" ADD CONSTRAINT "absence_mail_to_staff_id_staff_user_id_fk" FOREIGN KEY ("to_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_mail" ADD CONSTRAINT "absence_mail_to_parent_id_parent_id_fk" FOREIGN KEY ("to_parent_id") REFERENCES "public"."parent"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_absence" ADD CONSTRAINT "event_absence_event_id_club_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."club_event"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_absence" ADD CONSTRAINT "event_absence_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_absence" ADD CONSTRAINT "event_absence_said_by_parent_id_fk" FOREIGN KEY ("said_by") REFERENCES "public"."parent"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_event_id_club_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."club_event"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_attendance" ADD CONSTRAINT "event_attendance_marked_by_staff_user_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "absence_mail_queued_ix" ON "absence_mail" USING btree ("status") WHERE status = 'queued';--> statement-breakpoint
CREATE INDEX "absence_mail_event_ix" ON "absence_mail" USING btree ("event_id","student_id");--> statement-breakpoint
CREATE UNIQUE INDEX "event_absence_uq" ON "event_absence" USING btree ("event_id","student_id");--> statement-breakpoint
CREATE INDEX "event_absence_student_ix" ON "event_absence" USING btree ("student_id");--> statement-breakpoint
CREATE UNIQUE INDEX "event_attendance_uq" ON "event_attendance" USING btree ("event_id","student_id");--> statement-breakpoint
CREATE INDEX "event_attendance_student_ix" ON "event_attendance" USING btree ("student_id");--> statement-breakpoint
ALTER TABLE "club_event" ADD CONSTRAINT "club_event_absence_told_to_staff_user_id_fk" FOREIGN KEY ("absence_told_to") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_event" ADD CONSTRAINT "club_event_told_to_asks" CHECK ("club_event"."absence_told_to" is null or "club_event"."asks_absence");