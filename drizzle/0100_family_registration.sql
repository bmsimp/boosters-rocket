CREATE TABLE "registration" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"family_name" text NOT NULL,
	"other_name" text,
	"other_email" text,
	"state" text DEFAULT 'waiting' NOT NULL,
	"family_id" uuid,
	"own_guardian_id" uuid,
	"other_guardian_id" uuid,
	"note" text,
	"answered_by" uuid,
	"answered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "registration_state" CHECK ("registration"."state" in ('waiting', 'added', 'declined', 'closed')),
	CONSTRAINT "registration_email_length" CHECK (char_length("registration"."email") between 3 and 320),
	CONSTRAINT "registration_name_length" CHECK (char_length("registration"."name") between 1 and 100),
	CONSTRAINT "registration_family_name_length" CHECK (char_length("registration"."family_name") between 1 and 100),
	CONSTRAINT "registration_other" CHECK (("registration"."other_name" is null) = ("registration"."other_email" is null)),
	CONSTRAINT "registration_other_name_length" CHECK ("registration"."other_name" is null or char_length("registration"."other_name") between 1 and 100),
	CONSTRAINT "registration_other_email_length" CHECK ("registration"."other_email" is null or char_length("registration"."other_email") between 3 and 320),
	CONSTRAINT "registration_answered" CHECK (("registration"."state" = 'waiting') = ("registration"."answered_at" is null) and ("registration"."state" = 'waiting') = ("registration"."answered_by" is null)),
	CONSTRAINT "registration_family" CHECK (("registration"."state" <> 'added' or "registration"."family_id" is not null) and ("registration"."state" <> 'declined' or "registration"."family_id" is null)),
	CONSTRAINT "registration_note" CHECK ("registration"."note" is null or ("registration"."state" = 'declined' and char_length("registration"."note") between 1 and 500))
);
--> statement-breakpoint
CREATE TABLE "registration_ask" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "registration_ask_email_length" CHECK (char_length("registration_ask"."email") between 3 and 320)
);
--> statement-breakpoint
CREATE TABLE "registration_student" (
	"registration_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"student_id" uuid,
	CONSTRAINT "registration_student_registration_id_position_pk" PRIMARY KEY("registration_id","position"),
	CONSTRAINT "registration_student_position" CHECK ("registration_student"."position" between 1 and 8),
	CONSTRAINT "registration_student_name_length" CHECK (char_length("registration_student"."name") between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "registration" ADD CONSTRAINT "registration_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration" ADD CONSTRAINT "registration_own_guardian_id_guardian_id_fk" FOREIGN KEY ("own_guardian_id") REFERENCES "public"."guardian"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration" ADD CONSTRAINT "registration_other_guardian_id_guardian_id_fk" FOREIGN KEY ("other_guardian_id") REFERENCES "public"."guardian"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration" ADD CONSTRAINT "registration_answered_by_staff_user_id_fk" FOREIGN KEY ("answered_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration_student" ADD CONSTRAINT "registration_student_registration_id_registration_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."registration"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration_student" ADD CONSTRAINT "registration_student_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "registration_state_ix" ON "registration" USING btree ("state","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "registration_ask_token_uq" ON "registration_ask" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "registration_ask_email_ix" ON "registration_ask" USING btree ("email");--> statement-breakpoint
CREATE INDEX "registration_ask_expires_ix" ON "registration_ask" USING btree ("expires_at");