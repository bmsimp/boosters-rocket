-- The QuickBooks-native store (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 9, slice Q1): the
-- store's items are the club's QuickBooks products and services, read in. QuickBooks' item list keeps what the store
-- shows (description, price, taxable, count, category); an item may keep its sizes in the portal (`own_sizes`); a size
-- may be counted by its source (`stock_at_source`).
ALTER TABLE "qbo_item" ADD COLUMN "description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "qbo_item" ADD COLUMN "unit_price_cents" integer;--> statement-breakpoint
ALTER TABLE "qbo_item" ADD COLUMN "taxable" boolean;--> statement-breakpoint
ALTER TABLE "qbo_item" ADD COLUMN "qty_on_hand" integer;--> statement-breakpoint
ALTER TABLE "qbo_item" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "store_item" ADD COLUMN "own_sizes" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "store_option" ADD COLUMN "stock_at_source" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Items set up the P3 way (section 9.5), only while the store is the portal's own and QuickBooks is on: each portal item
-- tied to a QuickBooks product that is still active and sold there (not a category or a bundle), in the company the
-- roster was read from, becomes that item's row (the same row, so its orders, bag lines, sizes, prices, stock, holds and
-- photo stay), its sizes kept in the portal; the catalog's read then finds it. Where two or more were tied to one product, the first in the
-- store's order (shown first, then by place, name and id) becomes it; the others, and every portal item tied to none,
-- are hidden and kept as the portal's, listed on Store items to be made in QuickBooks. Orders waiting on an invoice are
-- untouched. One audit row of counts, then the store is QuickBooks'.
CREATE TEMPORARY TABLE "q1_move" ON COMMIT DROP AS
  SELECT si."id" AS "item_id", qsi."item_qbo_id",
    row_number() OVER (PARTITION BY qsi."item_qbo_id" ORDER BY si."shown" DESC, si."place", si."name", si."id") AS "rank"
  FROM "store_item" si JOIN "qbo_store_item" qsi ON qsi."item_id" = si."id"
    JOIN "qbo_item" qi ON qi."qbo_id" = qsi."item_qbo_id" AND qi."realm_id" = qsi."realm_id" AND qi."active" AND qi."type" IN ('Service', 'NonInventory', 'Inventory')
  WHERE si."source" = 'portal' AND si."gone_at" IS NULL
    AND qsi."realm_id" = (SELECT "value"->>'realmId' FROM "setting" WHERE "key" = 'roster.source')
    AND EXISTS (SELECT 1 FROM "setting" WHERE "key" = 'store.where' AND "value" = '{"where":"portal"}'::jsonb)
    AND EXISTS (SELECT 1 FROM "setting" WHERE "key" = 'plugins.on' AND "value" @> '["quickbooks"]'::jsonb);--> statement-breakpoint
INSERT INTO "audit_log" ("door", "actor_label", "action", "target_type", "before", "after")
  SELECT 'system', 'migration', 'store.where.changed', 'store_item', '{"where":"portal"}'::jsonb, jsonb_build_object('where', 'quickbooks', 'why', 'qbo_native',
    'cause', 'migration 0075_store_qbo_native',
    'moved', (SELECT count(*) FROM "q1_move" WHERE "rank" = 1),
    'needOwnItem', (SELECT count(*) FROM "store_item" WHERE "source" = 'portal' AND "gone_at" IS NULL) - (SELECT count(*) FROM "q1_move" WHERE "rank" = 1))
  WHERE EXISTS (SELECT 1 FROM "setting" WHERE "key" = 'store.where' AND "value" = '{"where":"portal"}'::jsonb)
    AND EXISTS (SELECT 1 FROM "setting" WHERE "key" = 'plugins.on' AND "value" @> '["quickbooks"]'::jsonb);--> statement-breakpoint
UPDATE "store_item" SET "source" = 'quickbooks', "source_id" = m."item_qbo_id", "own_sizes" = true, "updated_at" = now()
  FROM "q1_move" m WHERE m."item_id" = "store_item"."id" AND m."rank" = 1;--> statement-breakpoint
UPDATE "store_item" SET "shown" = false, "updated_at" = now()
  WHERE "source" = 'portal' AND "gone_at" IS NULL AND "shown"
    AND EXISTS (SELECT 1 FROM "setting" WHERE "key" = 'store.where' AND "value" = '{"where":"portal"}'::jsonb)
    AND EXISTS (SELECT 1 FROM "setting" WHERE "key" = 'plugins.on' AND "value" @> '["quickbooks"]'::jsonb);--> statement-breakpoint
UPDATE "setting" SET "value" = '{"where":"quickbooks"}'::jsonb, "updated_at" = now()
  WHERE "key" = 'store.where' AND "value" = '{"where":"portal"}'::jsonb
    AND EXISTS (SELECT 1 FROM "setting" WHERE "key" = 'plugins.on' AND "value" @> '["quickbooks"]'::jsonb);--> statement-breakpoint
DROP TABLE "qbo_store_item" CASCADE;
