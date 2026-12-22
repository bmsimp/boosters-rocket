CREATE TABLE "club_file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"size" integer NOT NULL,
	"bytes" "bytea" NOT NULL,
	"position" integer NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"added_by" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"replaced_by" uuid,
	"replaced_at" timestamp with time zone,
	CONSTRAINT "club_file_name_length" CHECK (char_length("club_file"."name") between 1 and 120),
	CONSTRAINT "club_file_size" CHECK ("club_file"."size" between 1 and 10485760),
	CONSTRAINT "club_file_position" CHECK ("club_file"."position" >= 1),
	CONSTRAINT "club_file_revision" CHECK ("club_file"."revision" >= 1),
	CONSTRAINT "club_file_replaced_by_with_at" CHECK (("club_file"."replaced_by" is null) = ("club_file"."replaced_at" is null))
);
--> statement-breakpoint
ALTER TABLE "club_file" ADD CONSTRAINT "club_file_added_by_staff_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_file" ADD CONSTRAINT "club_file_replaced_by_staff_user_id_fk" FOREIGN KEY ("replaced_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;