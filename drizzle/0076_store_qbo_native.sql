ALTER TABLE "qbo_item" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "qbo_item" ADD COLUMN "unit_price_cents" integer;--> statement-breakpoint
ALTER TABLE "qbo_item" ADD COLUMN "taxable" boolean;--> statement-breakpoint
ALTER TABLE "qbo_item" ADD COLUMN "qty_on_hand" integer;--> statement-breakpoint
ALTER TABLE "qbo_item" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "store_item" ADD COLUMN "own_sizes" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "store_item" ADD COLUMN "own_description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "store_option" ADD COLUMN "stock_at_source" boolean DEFAULT false NOT NULL;