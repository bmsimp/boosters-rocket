CREATE TABLE "qbo_store_invoice" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"family_id" uuid NOT NULL,
	"customer_qbo_id" text NOT NULL,
	"realm_id" text NOT NULL,
	"state" text NOT NULL,
	"invoice_qbo_id" text,
	"invoice_sync_token" text,
	"pay_url" text,
	"flag" text,
	"last_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qbo_store_invoice_made" CHECK ("qbo_store_invoice"."state" in ('being_invoiced', 'refused', 'stuck', 'ended', 'voided') or "qbo_store_invoice"."invoice_qbo_id" is not null),
	CONSTRAINT "qbo_store_invoice_pay_url" CHECK ("qbo_store_invoice"."pay_url" is null or ("qbo_store_invoice"."pay_url" like 'https://%' and char_length("qbo_store_invoice"."pay_url") <= 2000))
);
--> statement-breakpoint
CREATE TABLE "qbo_store_item" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"item_qbo_id" text NOT NULL,
	"realm_id" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "qbo_store_invoice" ADD CONSTRAINT "qbo_store_invoice_order_id_store_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."store_order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qbo_store_invoice" ADD CONSTRAINT "qbo_store_invoice_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qbo_store_item" ADD CONSTRAINT "qbo_store_item_item_id_store_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."store_item"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "qbo_store_invoice_state_ix" ON "qbo_store_invoice" USING btree ("state");