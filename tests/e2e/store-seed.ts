import type postgres from "postgres";
import { shirtPng } from "./store-photo";

/**
 * The club store scripts/seed-e2e.ts seeds (the store spec, slice C1), with fixed ids so the specs can open each page:
 * the portal's own store, open, with three items shown and one hidden, the T-shirt with a photo; the Quetzalcoatl family's bag (three lines) and
 * two orders, one paid and ready to pick up and one to pay at the booster table; and a paid order of the Rivera family,
 * whose total and id the Quetzalcoatl family must never see (OTHER_FAMILIES, tests/e2e/parent-session.spec.ts); and
 * another of theirs still to ship, whose address is the one the staff pages show (OTHER_FAMILIES has it too).
 */
export const E2E_STORE = {
  shirt: "57a0e000-0000-4000-8000-0000000000a1",
  hoodie: "57a0e000-0000-4000-8000-0000000000a2",
  ticket: "57a0e000-0000-4000-8000-0000000000a3",
  hidden: "57a0e000-0000-4000-8000-0000000000a4",
  shirtYouthM: "57a0e000-0000-4000-8000-0000000000b1",
  shirtYouthL: "57a0e000-0000-4000-8000-0000000000b2",
  shirtAdultS: "57a0e000-0000-4000-8000-0000000000b3",
  shirtAdultL: "57a0e000-0000-4000-8000-0000000000b4",
  hoodieAdultM: "57a0e000-0000-4000-8000-0000000000b5",
  ticketOne: "57a0e000-0000-4000-8000-0000000000b6",
  hiddenOne: "57a0e000-0000-4000-8000-0000000000b7",
  ownPaid: "57a0e000-0000-4000-8000-0000000000c1",
  ownTable: "57a0e000-0000-4000-8000-0000000000c2",
  otherPaid: "57a0e000-0000-4000-8000-0000000000c3",
  /** The Rivera family's order still to ship: $26.00 with its shipping. */
  otherToShip: "57a0e000-0000-4000-8000-0000000000c4",
  /** The T-shirt's photo (slice C2): a PNG drawn by tests/e2e/store-photo.ts. */
  shirtPhoto: "57a0e000-0000-4000-8000-0000000000d1",
  /** The Rivera family's order total: nine tickets. */
  otherTotal: "$72.00",
} as const;

/** Stores the store, the family records and Xochitl's student record found by `familyOf` and `studentOf` (by customer id). */
export async function storeStore(tx: postgres.TransactionSql, o: { zeldaId: string; anaId: string; staffId: string; familyOf: (c: string) => Promise<string>; studentOf: (c: string) => Promise<string> }): Promise<void> {
  const s = E2E_STORE;
  await tx`INSERT INTO setting (key, value) VALUES ('store.where', ${tx.json({ where: "portal" })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  const photo = Buffer.from(shirtPng());
  await tx`INSERT INTO store_photo (id, held_by, type, size, bytes) VALUES (${s.shirtPhoto}, null, 'png', ${photo.byteLength}, ${photo})`;
  await tx`INSERT INTO store_item (id, source, name, description, shown, place) VALUES
    (${s.shirt}, 'portal', 'Marching band T-shirt', 'Navy cotton tee with this year''s show logo on the front. Runs true to size.', true, 1),
    (${s.hoodie}, 'portal', 'Band hoodie', 'Heavy fleece with the club''s name down one sleeve.', true, 2),
    (${s.ticket}, 'portal', 'Winter concert ticket', 'One seat at the winter concert, Saturday at 2:00 pm.', true, 3),
    (${s.hidden}, 'portal', 'Last year''s scarf', '', false, 4)`;
  await tx`UPDATE store_item SET photo_id = ${s.shirtPhoto} WHERE id = ${s.shirt}`;
  await tx`INSERT INTO store_option (id, item_id, name, price_cents, stock, held, place) VALUES
    (${s.shirtYouthM}, ${s.shirt}, 'Youth M', 1800, 12, 0, 1),
    (${s.shirtYouthL}, ${s.shirt}, 'Youth L', 1800, 9, 0, 2),
    (${s.shirtAdultS}, ${s.shirt}, 'Adult S', 2000, 0, 0, 3),
    (${s.shirtAdultL}, ${s.shirt}, 'Adult L', 2000, null, 0, 4),
    (${s.hoodieAdultM}, ${s.hoodie}, 'Adult M', 3200, 10, 1, 1),
    (${s.ticketOne}, ${s.ticket}, 'One seat', 800, 112, 0, 1),
    (${s.hiddenOne}, ${s.hidden}, 'One size', 1200, null, 0, 1)`;
  const own = await o.familyOf("E2E-FAMILY"), other = await o.familyOf("E2E-10"), xochitl = await o.studentOf("E2E-S1");
  await tx`INSERT INTO store_bag_line (family_id, option_id, for_student_id, quantity, added_by) VALUES
    (${own}, ${s.shirtYouthM}, ${xochitl}, 1, ${o.zeldaId}),
    (${own}, ${s.shirtAdultL}, ${xochitl}, 2, ${o.zeldaId}),
    (${own}, ${s.ticketOne}, null, 2, ${o.zeldaId})`;
  await tx`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, paid_at, created_at) VALUES
    (${s.ownPaid}, ${own}, ${o.zeldaId}, 'portal', 'paid', 5200, now() - interval '1 day', now() - interval '1 day'),
    (${s.otherPaid}, ${other}, ${o.anaId}, 'portal', 'paid', 7200, now() - interval '2 days', now() - interval '2 days')`;
  await tx`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, created_at) VALUES
    (${s.ownTable}, ${own}, ${o.zeldaId}, 'portal', 'table', 3200, now() - interval '3 hours')`;
  await tx`INSERT INTO store_order (id, family_id, placed_by, source, state, total_cents, ship_cents, paid_at, created_at) VALUES
    (${s.otherToShip}, ${other}, ${o.anaId}, 'portal', 'paid', 2600, 800, now() - interval '2 days', now() - interval '2 days')`;
  await tx`INSERT INTO store_order_address (order_id, name, line1, line2, city, state, zip) VALUES
    (${s.otherToShip}, 'Ana Rivera', '48 Larkspur Parcel Lane', 'Unit 3', 'Springfield', 'IL', '62701')`;
  await tx`INSERT INTO store_order_line (order_id, option_id, item_name, option_name, for_student_id, for_name, quantity, price_cents) VALUES
    (${s.ownPaid}, ${s.shirtYouthL}, 'Marching band T-shirt', 'Youth L', ${xochitl}, 'Xochitl', 1, 1800),
    (${s.ownPaid}, ${s.shirtAdultS}, 'Marching band T-shirt', 'Adult S', null, 'The family', 1, 2000),
    (${s.ownPaid}, ${s.ticketOne}, 'Winter concert ticket', 'One seat', null, 'The family', 1, 800),
    (${s.ownPaid}, ${s.ticketOne}, 'Winter concert ticket', 'One seat', ${xochitl}, 'Xochitl', 1, 800),
    (${s.ownTable}, ${s.hoodieAdultM}, 'Band hoodie', 'Adult M', null, 'The family', 1, 3200),
    (${s.otherPaid}, ${s.ticketOne}, 'Winter concert ticket', 'One seat', null, 'The family', 9, 800),
    (${s.otherToShip}, ${s.shirtYouthM}, 'Marching band T-shirt', 'Youth M', null, 'The family', 1, 1800)`;
}
