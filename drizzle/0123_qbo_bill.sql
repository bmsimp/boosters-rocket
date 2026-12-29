CREATE TABLE "qbo_bill" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requirement_id" uuid,
	"family_id" uuid NOT NULL,
	"student_id" uuid,
	"customer_qbo_id" text NOT NULL,
	"item_qbo_id" text NOT NULL,
	"realm_id" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"due_on" date NOT NULL,
	"words" text,
	"state" text NOT NULL,
	"invoice_qbo_id" text,
	"invoice_number" text,
	"invoice_sync_token" text,
	"asked_by" uuid NOT NULL,
	"last_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qbo_bill_amount" CHECK ("qbo_bill"."amount_cents" > 0 and "qbo_bill"."amount_cents" <= 1000000),
	CONSTRAINT "qbo_bill_made" CHECK ("qbo_bill"."state" not in ('made', 'being_voided') or "qbo_bill"."invoice_qbo_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "qbo_bill_check" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_user_id" uuid NOT NULL,
	"requirement_id" uuid NOT NULL,
	"realm_id" text NOT NULL,
	"item_qbo_id" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"due_on" date NOT NULL,
	"count_from" date NOT NULL,
	"payment_due_on" date,
	"read_at" timestamp with time zone NOT NULL,
	"found" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "qbo_bill" ADD CONSTRAINT "qbo_bill_requirement_id_requirement_id_fk" FOREIGN KEY ("requirement_id") REFERENCES "public"."requirement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qbo_bill" ADD CONSTRAINT "qbo_bill_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qbo_bill" ADD CONSTRAINT "qbo_bill_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qbo_bill_check" ADD CONSTRAINT "qbo_bill_check_staff_user_id_staff_user_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qbo_bill_check" ADD CONSTRAINT "qbo_bill_check_requirement_id_requirement_id_fk" FOREIGN KEY ("requirement_id") REFERENCES "public"."requirement"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "qbo_bill_family_live_uq" ON "qbo_bill" USING btree ("requirement_id","family_id") WHERE state not in ('voided', 'refused') and student_id is null;--> statement-breakpoint
CREATE UNIQUE INDEX "qbo_bill_student_live_uq" ON "qbo_bill" USING btree ("requirement_id","student_id") WHERE state not in ('voided', 'refused') and student_id is not null;--> statement-breakpoint
CREATE INDEX "qbo_bill_requirement_ix" ON "qbo_bill" USING btree ("requirement_id");--> statement-breakpoint
CREATE INDEX "qbo_bill_family_id_ix" ON "qbo_bill" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "qbo_bill_student_id_ix" ON "qbo_bill" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX "qbo_bill_state_ix" ON "qbo_bill" USING btree ("state");--> statement-breakpoint
CREATE UNIQUE INDEX "qbo_bill_check_uq" ON "qbo_bill_check" USING btree ("staff_user_id","requirement_id");--> statement-breakpoint
CREATE INDEX "qbo_bill_check_requirement_ix" ON "qbo_bill_check" USING btree ("requirement_id");