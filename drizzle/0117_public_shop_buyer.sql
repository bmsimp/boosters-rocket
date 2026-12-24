CREATE TABLE "store_buyer" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"name" text,
	"email" text,
	"pickup_name" text,
	"press_id" uuid NOT NULL,
	"receipt_status" text,
	"receipt_tries" integer DEFAULT 0 NOT NULL,
	"receipt_reason" text,
	"receipt_queued_at" timestamp with time zone,
	"receipt_sent_at" timestamp with time zone,
	"receipt_next_try_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_buyer_press_uq" UNIQUE("press_id"),
	CONSTRAINT "store_buyer_removed" CHECK (("store_buyer"."removed_at" is null) = ("store_buyer"."name" is not null) and ("store_buyer"."removed_at" is null) = ("store_buyer"."email" is not null) and ("store_buyer"."removed_at" is null or ("store_buyer"."pickup_name" is null and "store_buyer"."receipt_reason" is null))),
	CONSTRAINT "store_buyer_lengths" CHECK (char_length("store_buyer"."name") between 1 and 100 and char_length("store_buyer"."email") between 3 and 254 and char_length("store_buyer"."pickup_name") between 1 and 100 and char_length("store_buyer"."receipt_reason") <= 200),
	CONSTRAINT "store_buyer_receipt" CHECK ("store_buyer"."receipt_status" in ('queued', 'sent', 'failed') and ("store_buyer"."receipt_status" is null) = ("store_buyer"."receipt_queued_at" is null))
);
--> statement-breakpoint
ALTER TABLE "store_order" ALTER COLUMN "family_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "store_order" ALTER COLUMN "placed_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "store_buyer" ADD CONSTRAINT "store_buyer_order_id_store_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."store_order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "store_buyer_receipt_ix" ON "store_buyer" USING btree ("receipt_queued_at") WHERE receipt_status = 'queued';--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_family_with_parent" CHECK (("store_order"."family_id" is null) = ("store_order"."placed_by" is null));