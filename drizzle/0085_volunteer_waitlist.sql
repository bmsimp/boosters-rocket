CREATE TABLE "volunteer_waitlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shift_id" uuid NOT NULL,
	"family_id" uuid NOT NULL,
	"asked_by" uuid NOT NULL,
	"filler_kind" text NOT NULL,
	"filler_parent_id" uuid,
	"student_id" uuid,
	"filler_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_why" text,
	"signup_id" uuid,
	"tell" text,
	"tried_at" timestamp with time zone,
	"outcome" text,
	CONSTRAINT "volunteer_waitlist_filler_record" CHECK (("volunteer_waitlist"."filler_kind" = 'guardian' and "volunteer_waitlist"."filler_parent_id" is not null and "volunteer_waitlist"."student_id" is null) or ("volunteer_waitlist"."filler_kind" = 'student' and "volunteer_waitlist"."student_id" is not null and "volunteer_waitlist"."filler_parent_id" is null)),
	CONSTRAINT "volunteer_waitlist_ended" CHECK (("volunteer_waitlist"."ended_at" is null) = ("volunteer_waitlist"."ended_why" is null)),
	CONSTRAINT "volunteer_waitlist_given" CHECK (("volunteer_waitlist"."signup_id" is not null) = ("volunteer_waitlist"."ended_why" is not distinct from 'given'))
);
--> statement-breakpoint
ALTER TABLE "volunteer_waitlist" ADD CONSTRAINT "volunteer_waitlist_shift_id_volunteer_shift_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."volunteer_shift"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "volunteer_waitlist" ADD CONSTRAINT "volunteer_waitlist_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "volunteer_waitlist" ADD CONSTRAINT "volunteer_waitlist_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "volunteer_waitlist" ADD CONSTRAINT "volunteer_waitlist_signup_id_volunteer_signup_id_fk" FOREIGN KEY ("signup_id") REFERENCES "public"."volunteer_signup"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "volunteer_waitlist_shift_ix" ON "volunteer_waitlist" USING btree ("shift_id","created_at","id");--> statement-breakpoint
CREATE INDEX "volunteer_waitlist_family_id_ix" ON "volunteer_waitlist" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "volunteer_waitlist_student_id_ix" ON "volunteer_waitlist" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "volunteer_waitlist_tell_ix" ON "volunteer_waitlist" USING btree ("tell") WHERE tell is not null and outcome is distinct from 'sent';--> statement-breakpoint
CREATE UNIQUE INDEX "volunteer_waitlist_guardian_uq" ON "volunteer_waitlist" USING btree ("shift_id","filler_parent_id") WHERE ended_at is null and filler_kind = 'guardian';--> statement-breakpoint
CREATE UNIQUE INDEX "volunteer_waitlist_student_id_uq" ON "volunteer_waitlist" USING btree ("shift_id","student_id") WHERE ended_at is null and filler_kind = 'student';