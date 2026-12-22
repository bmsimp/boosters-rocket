CREATE TABLE "health_reader" (
	"staff_user_id" uuid PRIMARY KEY NOT NULL,
	"added_by" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "health_sheet" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trip_name" text NOT NULL,
	"trip_on" date NOT NULL,
	"trip_ends_on" date NOT NULL,
	"student_ids" uuid[] NOT NULL,
	"printed_by" uuid NOT NULL,
	"printed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"destroyed_at" timestamp with time zone,
	"destroyed_by" uuid,
	CONSTRAINT "health_sheet_days" CHECK ("health_sheet"."trip_ends_on" >= "health_sheet"."trip_on"),
	CONSTRAINT "health_sheet_destroyed" CHECK (("health_sheet"."destroyed_at" is null) = ("health_sheet"."destroyed_by" is null))
);
--> statement-breakpoint
CREATE TABLE "student_health" (
	"student_id" uuid PRIMARY KEY NOT NULL,
	"family_id" uuid NOT NULL,
	"details_ciphertext" text NOT NULL,
	"details_key_id" text NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"checked_by" uuid NOT NULL,
	"version" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "health_reader" ADD CONSTRAINT "health_reader_staff_user_id_staff_user_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_reader" ADD CONSTRAINT "health_reader_added_by_staff_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_sheet" ADD CONSTRAINT "health_sheet_printed_by_staff_user_id_fk" FOREIGN KEY ("printed_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "health_sheet" ADD CONSTRAINT "health_sheet_destroyed_by_staff_user_id_fk" FOREIGN KEY ("destroyed_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_health" ADD CONSTRAINT "student_health_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_health" ADD CONSTRAINT "student_health_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_health" ADD CONSTRAINT "student_health_checked_by_parent_id_fk" FOREIGN KEY ("checked_by") REFERENCES "public"."parent"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "student_health_family_ix" ON "student_health" USING btree ("family_id");