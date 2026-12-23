CREATE TABLE "store_order_mail" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"to_parent_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"reason" text,
	"sent_at" timestamp with time zone,
	"next_try_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_order_mail_status" CHECK ("store_order_mail"."status" in ('queued', 'sent', 'failed') and ("store_order_mail"."sent_at" is not null) = ("store_order_mail"."status" = 'sent')),
	CONSTRAINT "store_order_mail_reason_length" CHECK ("store_order_mail"."reason" is null or char_length("store_order_mail"."reason") <= 200)
);
--> statement-breakpoint
ALTER TABLE "store_order_mail" ADD CONSTRAINT "store_order_mail_order_id_store_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."store_order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_order_mail" ADD CONSTRAINT "store_order_mail_to_parent_id_parent_id_fk" FOREIGN KEY ("to_parent_id") REFERENCES "public"."parent"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "store_order_mail_queued_uq" ON "store_order_mail" USING btree ("order_id") WHERE status = 'queued';--> statement-breakpoint
CREATE INDEX "store_order_mail_order_ix" ON "store_order_mail" USING btree ("order_id","created_at");