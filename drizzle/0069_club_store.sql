CREATE TABLE "store_bag_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"option_id" uuid NOT NULL,
	"for_student_id" uuid,
	"quantity" integer NOT NULL,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_bag_line_quantity" CHECK ("store_bag_line"."quantity" between 1 and 20)
);
--> statement-breakpoint
CREATE TABLE "store_item" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"source_id" text,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"shown" boolean DEFAULT false NOT NULL,
	"place" integer DEFAULT 0 NOT NULL,
	"gone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_item_source_shape" CHECK ("store_item"."source" ~ '^[a-z][a-z0-9-]{0,39}$'),
	CONSTRAINT "store_item_source_id" CHECK (("store_item"."source" = 'portal') = ("store_item"."source_id" is null)),
	CONSTRAINT "store_item_name_length" CHECK (char_length("store_item"."name") between 1 and 200),
	CONSTRAINT "store_item_description_length" CHECK (char_length("store_item"."description") <= 4000)
);
--> statement-breakpoint
CREATE TABLE "store_option" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"source_id" text,
	"name" text NOT NULL,
	"price_cents" integer NOT NULL,
	"stock" integer,
	"held" integer DEFAULT 0 NOT NULL,
	"place" integer DEFAULT 0 NOT NULL,
	"gone_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_option_name_length" CHECK (char_length("store_option"."name") between 1 and 100),
	CONSTRAINT "store_option_price" CHECK ("store_option"."price_cents" >= 0 and "store_option"."price_cents" <= 10000000),
	CONSTRAINT "store_option_stock" CHECK ("store_option"."stock" is null or "store_option"."stock" >= 0),
	CONSTRAINT "store_option_held" CHECK ("store_option"."held" >= 0)
);
--> statement-breakpoint
CREATE TABLE "store_order" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"placed_by" uuid NOT NULL,
	"source" text NOT NULL,
	"state" text NOT NULL,
	"total_cents" integer NOT NULL,
	"pay_plugin" text,
	"provider_ref" text,
	"pay_url" text,
	"paid_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"picked_up_at" timestamp with time zone,
	"picked_up_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_order_ref_with_plugin" CHECK ("store_order"."provider_ref" is null or "store_order"."pay_plugin" is not null),
	CONSTRAINT "store_order_table_no_plugin" CHECK ("store_order"."state" <> 'table' or "store_order"."pay_plugin" is null),
	CONSTRAINT "store_order_total" CHECK ("store_order"."total_cents" >= 0),
	CONSTRAINT "store_order_paid_at" CHECK (("store_order"."paid_at" is null) = ("store_order"."state" in ('waiting', 'table', 'expired', 'cancelled'))),
	CONSTRAINT "store_order_picked_up_together" CHECK (("store_order"."picked_up_at" is null) = ("store_order"."picked_up_by" is null) and ("store_order"."picked_up_at" is null or "store_order"."state" in ('paid', 'refunded')))
);
--> statement-breakpoint
CREATE TABLE "store_order_line" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"option_id" uuid NOT NULL,
	"item_name" text NOT NULL,
	"option_name" text NOT NULL,
	"for_student_id" uuid,
	"for_name" text NOT NULL,
	"quantity" integer NOT NULL,
	"price_cents" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_order_line_quantity" CHECK ("store_order_line"."quantity" between 1 and 20),
	CONSTRAINT "store_order_line_price" CHECK ("store_order_line"."price_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "store_bag_line" ADD CONSTRAINT "store_bag_line_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_bag_line" ADD CONSTRAINT "store_bag_line_option_id_store_option_id_fk" FOREIGN KEY ("option_id") REFERENCES "public"."store_option"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_bag_line" ADD CONSTRAINT "store_bag_line_for_student_id_student_id_fk" FOREIGN KEY ("for_student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_bag_line" ADD CONSTRAINT "store_bag_line_added_by_parent_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."parent"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_option" ADD CONSTRAINT "store_option_item_id_store_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."store_item"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_placed_by_parent_id_fk" FOREIGN KEY ("placed_by") REFERENCES "public"."parent"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_picked_up_by_staff_user_id_fk" FOREIGN KEY ("picked_up_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_order_line" ADD CONSTRAINT "store_order_line_order_id_store_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."store_order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_order_line" ADD CONSTRAINT "store_order_line_option_id_store_option_id_fk" FOREIGN KEY ("option_id") REFERENCES "public"."store_option"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_order_line" ADD CONSTRAINT "store_order_line_for_student_id_student_id_fk" FOREIGN KEY ("for_student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "store_bag_line_student_uq" ON "store_bag_line" USING btree ("family_id","option_id","for_student_id") WHERE for_student_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "store_bag_line_family_uq" ON "store_bag_line" USING btree ("family_id","option_id") WHERE for_student_id is null;--> statement-breakpoint
CREATE INDEX "store_bag_line_option_ix" ON "store_bag_line" USING btree ("option_id");--> statement-breakpoint
CREATE UNIQUE INDEX "store_item_source_uq" ON "store_item" USING btree ("source","source_id") WHERE source_id is not null;--> statement-breakpoint
CREATE INDEX "store_item_shown_ix" ON "store_item" USING btree ("source","shown","place");--> statement-breakpoint
CREATE UNIQUE INDEX "store_option_source_uq" ON "store_option" USING btree ("item_id","source_id") WHERE source_id is not null;--> statement-breakpoint
CREATE INDEX "store_option_item_ix" ON "store_option" USING btree ("item_id","place");--> statement-breakpoint
CREATE UNIQUE INDEX "store_order_provider_ref_uq" ON "store_order" USING btree ("pay_plugin","provider_ref") WHERE provider_ref is not null;--> statement-breakpoint
CREATE INDEX "store_order_family_ix" ON "store_order" USING btree ("family_id","created_at");--> statement-breakpoint
CREATE INDEX "store_order_state_ix" ON "store_order" USING btree ("state","created_at");--> statement-breakpoint
CREATE INDEX "store_order_line_order_ix" ON "store_order_line" USING btree ("order_id");