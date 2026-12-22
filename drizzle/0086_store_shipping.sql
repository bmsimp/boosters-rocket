CREATE TABLE "store_order_address" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"line1" text NOT NULL,
	"line2" text,
	"city" text NOT NULL,
	"state" text NOT NULL,
	"zip" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_order_address_lengths" CHECK (char_length("store_order_address"."name") >= 1 and char_length("store_order_address"."name") <= 100 and char_length("store_order_address"."line1") between 1 and 100 and ("store_order_address"."line2" is null or char_length("store_order_address"."line2") between 1 and 100) and char_length("store_order_address"."city") between 1 and 100),
	CONSTRAINT "store_order_address_state" CHECK ("store_order_address"."state" ~ '^[A-Z]{2}$'),
	CONSTRAINT "store_order_address_zip" CHECK ("store_order_address"."zip" ~ '^[0-9]{5}(-[0-9]{4})?$')
);
--> statement-breakpoint
ALTER TABLE "store_item" ADD COLUMN "ships" text DEFAULT 'no' NOT NULL;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "ship_cents" integer;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "sent_by" uuid;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "carrier" text;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "tracking" text;--> statement-breakpoint
ALTER TABLE "store_order_address" ADD CONSTRAINT "store_order_address_order_id_store_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."store_order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_sent_by_staff_user_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_item" ADD CONSTRAINT "store_item_ships" CHECK ("store_item"."ships" in ('no', 'yes', 'heavy'));--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_ship" CHECK ("store_order"."ship_cents" is null or ("store_order"."ship_cents" >= 0 and "store_order"."ship_cents" <= "store_order"."total_cents" and "store_order"."state" <> 'table' and "store_order"."picked_up_at" is null));--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_sent" CHECK (("store_order"."sent_at" is null) = ("store_order"."sent_by" is null) and ("store_order"."sent_at" is null or ("store_order"."ship_cents" is not null and "store_order"."state" in ('paid', 'refunded'))));--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_carrier" CHECK ("store_order"."carrier" is null or ("store_order"."sent_at" is not null and "store_order"."carrier" in ('usps', 'ups', 'fedex', 'another')));--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_tracking" CHECK ("store_order"."tracking" is null or ("store_order"."sent_at" is not null and "store_order"."tracking" ~ '^[A-Za-z0-9 ]{8,40}$'));