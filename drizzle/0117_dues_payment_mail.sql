CREATE TABLE "dues_payment_mail" (
	"payment_id" uuid PRIMARY KEY NOT NULL,
	"to_parent_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"reason" text,
	"sent_at" timestamp with time zone,
	"next_try_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dues_payment_mail_status" CHECK ("dues_payment_mail"."status" in ('queued', 'sent', 'failed') and ("dues_payment_mail"."sent_at" is not null) = ("dues_payment_mail"."status" = 'sent')),
	CONSTRAINT "dues_payment_mail_reason_length" CHECK ("dues_payment_mail"."reason" is null or char_length("dues_payment_mail"."reason") <= 200)
);
--> statement-breakpoint
ALTER TABLE "dues_payment_mail" ADD CONSTRAINT "dues_payment_mail_payment_id_dues_payment_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."dues_payment"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dues_payment_mail" ADD CONSTRAINT "dues_payment_mail_to_parent_id_parent_id_fk" FOREIGN KEY ("to_parent_id") REFERENCES "public"."parent"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dues_payment_mail_queued_ix" ON "dues_payment_mail" USING btree ("created_at") WHERE status = 'queued';