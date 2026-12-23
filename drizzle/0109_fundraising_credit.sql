CREATE TABLE "fundraiser" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"held_on" date NOT NULL,
	"raised_cents" integer NOT NULL,
	"way" text DEFAULT 'equal' NOT NULL,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fundraiser_name_length" CHECK (char_length("fundraiser"."name") between 1 and 60),
	CONSTRAINT "fundraiser_raised" CHECK ("fundraiser"."raised_cents" between 1 and 100000000),
	CONSTRAINT "fundraiser_way" CHECK ("fundraiser"."way" in ('equal', 'family'))
);
--> statement-breakpoint
CREATE TABLE "fundraising_credit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fundraiser_id" uuid NOT NULL,
	"family_id" uuid NOT NULL,
	"student_id" uuid,
	"cents" integer NOT NULL,
	"given_by" uuid NOT NULL,
	"taken_back_cents" integer DEFAULT 0 NOT NULL,
	"taken_back_at" timestamp with time zone,
	"taken_back_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fundraising_credit_cents" CHECK ("fundraising_credit"."cents" > 0 and "fundraising_credit"."taken_back_cents" between 0 and "fundraising_credit"."cents"),
	CONSTRAINT "fundraising_credit_taken_back_together" CHECK (("fundraising_credit"."taken_back_cents" > 0) = ("fundraising_credit"."taken_back_at" is not null) and ("fundraising_credit"."taken_back_at" is null) = ("fundraising_credit"."taken_back_by" is null))
);
--> statement-breakpoint
CREATE TABLE "fundraising_use" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"requirement_id" uuid NOT NULL,
	"for_family_id" uuid,
	"for_student_id" uuid,
	"cents" integer NOT NULL,
	"state" text NOT NULL,
	"used_by" uuid NOT NULL,
	"put_back_at" timestamp with time zone,
	"put_back_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fundraising_use_one_subject" CHECK (num_nonnulls("fundraising_use"."for_family_id", "fundraising_use"."for_student_id") = 1 and ("fundraising_use"."for_family_id" is null or "fundraising_use"."for_family_id" = "fundraising_use"."family_id")),
	CONSTRAINT "fundraising_use_cents" CHECK ("fundraising_use"."cents" > 0),
	CONSTRAINT "fundraising_use_state" CHECK ("fundraising_use"."state" in ('waiting', 'used', 'put_back', 'stuck')),
	CONSTRAINT "fundraising_use_put_back_together" CHECK (("fundraising_use"."state" = 'put_back') = ("fundraising_use"."put_back_at" is not null) and ("fundraising_use"."put_back_at" is null) = ("fundraising_use"."put_back_by" is null))
);
--> statement-breakpoint
ALTER TABLE "fundraiser" ADD CONSTRAINT "fundraiser_added_by_staff_user_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fundraising_credit" ADD CONSTRAINT "fundraising_credit_fundraiser_id_fundraiser_id_fk" FOREIGN KEY ("fundraiser_id") REFERENCES "public"."fundraiser"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fundraising_credit" ADD CONSTRAINT "fundraising_credit_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fundraising_credit" ADD CONSTRAINT "fundraising_credit_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fundraising_credit" ADD CONSTRAINT "fundraising_credit_given_by_staff_user_id_fk" FOREIGN KEY ("given_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fundraising_credit" ADD CONSTRAINT "fundraising_credit_taken_back_by_staff_user_id_fk" FOREIGN KEY ("taken_back_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fundraising_use" ADD CONSTRAINT "fundraising_use_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fundraising_use" ADD CONSTRAINT "fundraising_use_requirement_id_requirement_id_fk" FOREIGN KEY ("requirement_id") REFERENCES "public"."requirement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fundraising_use" ADD CONSTRAINT "fundraising_use_for_family_id_family_id_fk" FOREIGN KEY ("for_family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fundraising_use" ADD CONSTRAINT "fundraising_use_for_student_id_student_id_fk" FOREIGN KEY ("for_student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fundraising_use" ADD CONSTRAINT "fundraising_use_used_by_staff_user_id_fk" FOREIGN KEY ("used_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fundraising_use" ADD CONSTRAINT "fundraising_use_put_back_by_staff_user_id_fk" FOREIGN KEY ("put_back_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fundraising_credit_live_student_uq" ON "fundraising_credit" USING btree ("fundraiser_id","student_id") WHERE student_id is not null and taken_back_cents < cents;--> statement-breakpoint
CREATE UNIQUE INDEX "fundraising_credit_live_family_uq" ON "fundraising_credit" USING btree ("fundraiser_id","family_id") WHERE student_id is null and taken_back_cents < cents;--> statement-breakpoint
CREATE INDEX "fundraising_credit_fundraiser_ix" ON "fundraising_credit" USING btree ("fundraiser_id");--> statement-breakpoint
CREATE INDEX "fundraising_credit_family_ix" ON "fundraising_credit" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "fundraising_credit_student_ix" ON "fundraising_credit" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "fundraising_use_family_ix" ON "fundraising_use" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "fundraising_use_requirement_ix" ON "fundraising_use" USING btree ("requirement_id");--> statement-breakpoint
CREATE INDEX "fundraising_use_for_family_ix" ON "fundraising_use" USING btree ("for_family_id");--> statement-breakpoint
CREATE INDEX "fundraising_use_for_student_ix" ON "fundraising_use" USING btree ("for_student_id");