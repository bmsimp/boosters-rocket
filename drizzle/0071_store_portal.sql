CREATE TABLE "store_photo" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"held_by" uuid,
	"type" text NOT NULL,
	"size" integer NOT NULL,
	"bytes" "bytea" NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_photo_size" CHECK ("store_photo"."size" between 1 and 5242880)
);
--> statement-breakpoint
ALTER TABLE "store_item" ADD COLUMN "photo_id" uuid;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "paid_by" uuid;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "paid_cents" integer;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "paid_on" date;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "cancelled_by" uuid;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "staff_note" text;--> statement-breakpoint
ALTER TABLE "store_photo" ADD CONSTRAINT "store_photo_held_by_staff_user_id_fk" FOREIGN KEY ("held_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "store_photo_held_ix" ON "store_photo" USING btree ("held_by");--> statement-breakpoint
ALTER TABLE "store_item" ADD CONSTRAINT "store_item_photo_id_store_photo_id_fk" FOREIGN KEY ("photo_id") REFERENCES "public"."store_photo"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_paid_by_staff_user_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_cancelled_by_staff_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "store_item_photo_uq" ON "store_item" USING btree ("photo_id") WHERE photo_id is not null;--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_paid_by_hand" CHECK (("store_order"."paid_by" is null) = ("store_order"."paid_cents" is null) and ("store_order"."paid_by" is null) = ("store_order"."paid_on" is null) and ("store_order"."paid_by" is null or ("store_order"."state" in ('paid', 'refunded') and "store_order"."pay_plugin" is null and "store_order"."paid_cents" >= 0)));--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_cancelled_by" CHECK ("store_order"."cancelled_by" is null or "store_order"."state" = 'cancelled');--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_staff_note" CHECK ("store_order"."staff_note" is null or char_length("store_order"."staff_note") between 1 and 500);