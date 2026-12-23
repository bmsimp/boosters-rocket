CREATE TABLE "dues_payment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"started_by" uuid NOT NULL,
	"dues_cents" integer NOT NULL,
	"fee_cents" integer DEFAULT 0 NOT NULL,
	"total_cents" integer NOT NULL,
	"plugin" text NOT NULL,
	"provider_ref" text,
	"pay_url" text,
	"state" text DEFAULT 'open' NOT NULL,
	"taken_cents" integer,
	"refunded_cents" integer DEFAULT 0 NOT NULL,
	"paid_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"settled_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dues_payment_state" CHECK ("dues_payment"."state" in ('open', 'clearing', 'paid', 'refunded', 'closed')),
	CONSTRAINT "dues_payment_total" CHECK ("dues_payment"."dues_cents" > 0 and "dues_payment"."fee_cents" >= 0 and "dues_payment"."total_cents" = "dues_payment"."dues_cents" + "dues_payment"."fee_cents"),
	CONSTRAINT "dues_payment_taken" CHECK ("dues_payment"."refunded_cents" >= 0 and ("dues_payment"."taken_cents" is null or "dues_payment"."taken_cents" >= 0)),
	CONSTRAINT "dues_payment_paid_at" CHECK (("dues_payment"."paid_at" is not null) = ("dues_payment"."state" in ('paid', 'refunded'))),
	CONSTRAINT "dues_payment_closed_at" CHECK (("dues_payment"."closed_at" is not null) = ("dues_payment"."state" in ('refunded', 'closed'))),
	CONSTRAINT "dues_payment_settled_together" CHECK (("dues_payment"."settled_at" is null) = ("dues_payment"."settled_by" is null))
);
--> statement-breakpoint
CREATE TABLE "dues_payment_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payment_id" uuid NOT NULL,
	"requirement_id" uuid NOT NULL,
	"family_id" uuid,
	"student_id" uuid,
	"title" text NOT NULL,
	"for_name" text,
	"cents" integer NOT NULL,
	"refunded_cents" integer DEFAULT 0 NOT NULL,
	"underway" boolean NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dues_payment_line_one_subject" CHECK (num_nonnulls("dues_payment_line"."family_id", "dues_payment_line"."student_id") = 1),
	CONSTRAINT "dues_payment_line_cents" CHECK ("dues_payment_line"."cents" > 0 and "dues_payment_line"."refunded_cents" >= 0 and "dues_payment_line"."refunded_cents" <= "dues_payment_line"."cents")
);
--> statement-breakpoint
ALTER TABLE "dues_payment" ADD CONSTRAINT "dues_payment_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dues_payment" ADD CONSTRAINT "dues_payment_started_by_parent_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."parent"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dues_payment" ADD CONSTRAINT "dues_payment_settled_by_staff_user_id_fk" FOREIGN KEY ("settled_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dues_payment_line" ADD CONSTRAINT "dues_payment_line_payment_id_dues_payment_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."dues_payment"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dues_payment_line" ADD CONSTRAINT "dues_payment_line_requirement_id_requirement_id_fk" FOREIGN KEY ("requirement_id") REFERENCES "public"."requirement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dues_payment_line" ADD CONSTRAINT "dues_payment_line_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dues_payment_line" ADD CONSTRAINT "dues_payment_line_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dues_payment_provider_ref_uq" ON "dues_payment" USING btree ("plugin","provider_ref") WHERE provider_ref is not null;--> statement-breakpoint
CREATE INDEX "dues_payment_family_ix" ON "dues_payment" USING btree ("family_id","created_at");--> statement-breakpoint
CREATE INDEX "dues_payment_state_ix" ON "dues_payment" USING btree ("state","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "dues_payment_line_family_underway_uq" ON "dues_payment_line" USING btree ("requirement_id","family_id") WHERE underway;--> statement-breakpoint
CREATE UNIQUE INDEX "dues_payment_line_student_underway_uq" ON "dues_payment_line" USING btree ("requirement_id","student_id") WHERE underway;--> statement-breakpoint
CREATE INDEX "dues_payment_line_payment_ix" ON "dues_payment_line" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "dues_payment_line_requirement_ix" ON "dues_payment_line" USING btree ("requirement_id");--> statement-breakpoint
CREATE INDEX "dues_payment_line_family_ix" ON "dues_payment_line" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "dues_payment_line_student_ix" ON "dues_payment_line" USING btree ("student_id");