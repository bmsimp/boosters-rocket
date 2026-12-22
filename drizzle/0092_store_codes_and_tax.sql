CREATE TABLE "store_bag_code" (
	"family_id" uuid PRIMARY KEY NOT NULL,
	"code_id" uuid NOT NULL,
	"added_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "store_code" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"words" text NOT NULL,
	"capitals" text NOT NULL,
	"kind" text NOT NULL,
	"amount_cents" integer,
	"percent" integer,
	"chosen_items" boolean NOT NULL,
	"ends_on" date,
	"uses_max" integer,
	"once_each" boolean NOT NULL,
	"in_public_shop" boolean DEFAULT false NOT NULL,
	"made_by" uuid NOT NULL,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_code_words" CHECK ("store_code"."words" ~ '^[A-Za-z0-9-]{3,20}$'),
	CONSTRAINT "store_code_capitals" CHECK ("store_code"."capitals" = upper("store_code"."words")),
	CONSTRAINT "store_code_one_kind" CHECK (num_nonnulls("store_code"."amount_cents", "store_code"."percent") = 1),
	CONSTRAINT "store_code_kind" CHECK (("store_code"."kind" = 'amount') = ("store_code"."amount_cents" is not null)),
	CONSTRAINT "store_code_amount" CHECK ("store_code"."amount_cents" between 1 and 100000),
	CONSTRAINT "store_code_percent" CHECK ("store_code"."percent" between 1 and 100),
	CONSTRAINT "store_code_uses_max" CHECK ("store_code"."uses_max" between 1 and 100000),
	CONSTRAINT "store_code_public_not_once" CHECK (not ("store_code"."in_public_shop" and "store_code"."once_each"))
);
--> statement-breakpoint
CREATE TABLE "store_code_item" (
	"code_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	CONSTRAINT "store_code_item_code_id_item_id_pk" PRIMARY KEY("code_id","item_id")
);
--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "taken_cents" integer;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "tax_cents" integer;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "code_id" uuid;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "code_words" text;--> statement-breakpoint
ALTER TABLE "store_order" ADD COLUMN "discount_cents" integer;--> statement-breakpoint
ALTER TABLE "store_bag_code" ADD CONSTRAINT "store_bag_code_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_bag_code" ADD CONSTRAINT "store_bag_code_code_id_store_code_id_fk" FOREIGN KEY ("code_id") REFERENCES "public"."store_code"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_bag_code" ADD CONSTRAINT "store_bag_code_added_by_parent_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."parent"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_code" ADD CONSTRAINT "store_code_made_by_staff_user_id_fk" FOREIGN KEY ("made_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_code_item" ADD CONSTRAINT "store_code_item_code_id_store_code_id_fk" FOREIGN KEY ("code_id") REFERENCES "public"."store_code"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_code_item" ADD CONSTRAINT "store_code_item_item_id_store_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."store_item"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "store_bag_code_code_ix" ON "store_bag_code" USING btree ("code_id");--> statement-breakpoint
CREATE UNIQUE INDEX "store_code_running_uq" ON "store_code" USING btree ("capitals") WHERE ended_at is null;--> statement-breakpoint
CREATE INDEX "store_code_item_item_ix" ON "store_code_item" USING btree ("item_id");--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_code_id_store_code_id_fk" FOREIGN KEY ("code_id") REFERENCES "public"."store_code"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "store_order_code_ix" ON "store_order" USING btree ("code_id") WHERE code_id is not null;--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_code_together" CHECK (num_nonnulls("store_order"."code_id", "store_order"."code_words", "store_order"."discount_cents") in (0, 3));--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_discount" CHECK ("store_order"."discount_cents" > 0);--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_taken" CHECK ("store_order"."taken_cents" is null or ("store_order"."state" in ('paid', 'refunded') and "store_order"."pay_plugin" is not null and "store_order"."taken_cents" >= 0));--> statement-breakpoint
ALTER TABLE "store_order" ADD CONSTRAINT "store_order_tax" CHECK ("store_order"."tax_cents" is null or ("store_order"."taken_cents" is not null and "store_order"."tax_cents" between 0 and "store_order"."taken_cents"));