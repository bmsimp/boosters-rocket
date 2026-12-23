CREATE TABLE "lent_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"sort" text NOT NULL,
	"belongs_to" text NOT NULL,
	"replacement_cents" integer,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lent_item_name_length" CHECK (char_length("lent_item"."name") between 1 and 60),
	CONSTRAINT "lent_item_sort" CHECK ("lent_item"."sort" in ('uniform', 'instrument', 'other')),
	CONSTRAINT "lent_item_belongs_to" CHECK ("lent_item"."belongs_to" in ('club', 'school')),
	CONSTRAINT "lent_item_replacement_cents" CHECK ("lent_item"."replacement_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "lent_loan" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"piece_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"lent_on" date NOT NULL,
	"back_by" date,
	"lent_by" uuid NOT NULL,
	"ended_on" date,
	"ended_how" text,
	"ended_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lent_loan_ended_together" CHECK (("lent_loan"."ended_on" is null) = ("lent_loan"."ended_how" is null) and ("lent_loan"."ended_on" is null) = ("lent_loan"."ended_by" is null)),
	CONSTRAINT "lent_loan_ended_how" CHECK ("lent_loan"."ended_how" in ('returned', 'lost', 'undone'))
);
--> statement-breakpoint
CREATE TABLE "lent_piece" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"number" text NOT NULL,
	"size" text,
	"serial_number" text,
	"staff_note" text,
	"state" text DEFAULT 'ready' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lent_piece_number_length" CHECK (char_length("lent_piece"."number") between 1 and 20),
	CONSTRAINT "lent_piece_state" CHECK ("lent_piece"."state" in ('ready', 'set_aside', 'lost', 'retired'))
);
--> statement-breakpoint
ALTER TABLE "lent_loan" ADD CONSTRAINT "lent_loan_piece_id_lent_piece_id_fk" FOREIGN KEY ("piece_id") REFERENCES "public"."lent_piece"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lent_loan" ADD CONSTRAINT "lent_loan_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lent_loan" ADD CONSTRAINT "lent_loan_lent_by_staff_user_id_fk" FOREIGN KEY ("lent_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lent_loan" ADD CONSTRAINT "lent_loan_ended_by_staff_user_id_fk" FOREIGN KEY ("ended_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lent_piece" ADD CONSTRAINT "lent_piece_item_id_lent_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."lent_item"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lent_item_active_name_uq" ON "lent_item" USING btree (lower("name")) WHERE "lent_item"."active";--> statement-breakpoint
CREATE UNIQUE INDEX "lent_loan_open_piece_uq" ON "lent_loan" USING btree ("piece_id") WHERE "lent_loan"."ended_on" is null;--> statement-breakpoint
CREATE INDEX "lent_loan_piece_ix" ON "lent_loan" USING btree ("piece_id");--> statement-breakpoint
CREATE INDEX "lent_loan_student_ix" ON "lent_loan" USING btree ("student_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lent_piece_item_number_uq" ON "lent_piece" USING btree ("item_id",lower("number"));