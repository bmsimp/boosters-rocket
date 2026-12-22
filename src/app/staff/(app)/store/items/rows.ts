// What Store items' item form starts with and holds, shared by the page (a server component) and the form.

/** A size as the form holds it: its id once saved, its words as typed, and the stock count it was opened with. */
export type SizeRow = { key: string; id: string | null; name: string; price: string; stock: string; stockWas: string | null; held: number; atSource?: boolean; /** What a size whose price follows the books' costs now, "18.00": its field is blank. */ nowPrice?: string };
/** What the form starts with. */
export type ItemStart = { name: string; description: string; photoId: string | null; sizes: SizeRow[] };
/**
 * The books' product field, while the books pay for the store: its words, the products to choose from (each its id in
 * the books and its name, as text), and the item's own (null for none).
 */
export type ProductStart = { label: string; hint: string; choices: { value: string; label: string }[]; value: string | null };
/** What a save answers: on success, the item's sizes as saved, so a second save starts from them. */
export type Saved = { ok: true; message: string; itemId: string; sizes: { id: string; name: string; priceCents: number; follows?: boolean; stock: number | null; held: number }[] } | { ok: false; errors: string[] };
/** A price in cents as the field shows it: "18.00". */
export const priceField = (cents: number) => (cents / 100).toFixed(2);
/** A saved size as the form holds it. */
export const sizeRow = (s: { id: string; name: string; priceCents: number; follows?: boolean; stock: number | null; held: number; atSource?: boolean }): SizeRow =>
  ({ key: s.id, id: s.id, name: s.name, price: s.follows ? "" : priceField(s.priceCents), ...(s.follows ? { nowPrice: priceField(s.priceCents) } : {}), stock: s.stock === null ? "" : String(s.stock), stockWas: s.stock === null ? "" : String(s.stock), held: s.held, atSource: s.atSource ?? false });

