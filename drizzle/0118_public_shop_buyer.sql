CREATE TABLE "store_buyer" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"name" text,
	"email" text,
	"pickup_name" text,
	"press_id" uuid NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_buyer_press_uq" UNIQUE("press_id"),
	CONSTRAINT "store_buyer_removed" CHECK (("store_buyer"."removed_at" is null) = ("store_buyer"."name" is not null) and ("store_buyer"."removed_at" is null) = ("store_buyer"."email" is not null) and ("store_buyer"."removed_at" is null or "store_buyer"."pickup_name" is null)),
	CONSTRAINT "store_buyer_name_length" CHECK (char_length("store_buyer"."name") between 1 and 100),
	CONSTRAINT "store_buyer_email_length" CHECK (char_length("store_buyer"."email") between 3 and 254),
	CONSTRAINT "store_buyer_pickup_name_length" CHECK (char_length("store_buyer"."pickup_name") between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "store_receipt_mail" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"reason" text,
	"sent_at" timestamp with time zone,
	"next_try_at" timestamp with time zone,
	"last_tried_at" timestamp with time zone,
	"try_uncounted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_receipt_mail_order_uq" UNIQUE("order_id"),
	CONSTRAINT "store_receipt_mail_status" CHECK ("store_receipt_mail"."status" in ('queued', 'sent', 'failed') and ("store_receipt_mail"."sent_at" is not null) = ("store_receipt_mail"."status" = 'sent')),
	CONSTRAINT "store_receipt_mail_reason_length" CHECK ("store_receipt_mail"."reason" is null or char_length("store_receipt_mail"."reason") <= 200)
);
--> statement-breakpoint
ALTER TABLE "store_order" ALTER COLUMN "family_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "store_order" ALTER COLUMN "placed_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "store_buyer" ADD CONSTRAINT "store_buyer_order_id_store_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."store_order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_receipt_mail" ADD CONSTRAINT "store_receipt_mail_order_id_store_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."store_order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_family_with_parent" CHECK (("store_order"."family_id" is null) = ("store_order"."placed_by" is null));