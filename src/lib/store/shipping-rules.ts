// Shipping's plain rules (docs/superpowers/specs/2026-12-22-store-shipping-design.md, sections 2 to 7): what a bag pays
// to ship, which items can go, and what a US address must hold. Pure: no database, no family, nothing of the server's,
// so the bag's form checks an address by the same rules the server does. Parent code may import it
// (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).

/** Whether an item can be shipped: pickup only (how every item starts), can ship, or heavy (it pays the extra). */
export const ITEM_SHIPS = ["no", "yes", "heavy"] as const;
export type ItemShips = (typeof ITEM_SHIPS)[number];
export const SHIPS_WORDS: Readonly<Record<ItemShips, string>> = { no: "Pickup only", yes: "Can ship", heavy: "Heavy" };

/** The carriers a sent order may name (the table's check says the same). */
export const CARRIERS = ["usps", "ups", "fedex", "another"] as const;
export type Carrier = (typeof CARRIERS)[number];
/** Each carrier as Mark as sent offers it; `none` is an order sent with no carrier named. */
export const CARRIER_CHOICES: readonly (readonly [value: Carrier | "none", words: string])[] = [["usps", "USPS"], ["ups", "UPS"], ["fedex", "FedEx"], ["another", "Another"], ["none", "None"]];
/** The carriers a family is told by name. Another is one the portal can't name. */
export const CARRIER_NAMES: Readonly<Partial<Record<Carrier, string>>> = { usps: "USPS", ups: "UPS", fedex: "FedEx" };
/** Each carrier's own page for a tracking number: fixed here, so no address staff or anyone typed is ever a link. */
const TRACK_AT: Readonly<Partial<Record<Carrier, string>>> = {
  usps: "https://tools.usps.com/go/TrackConfirmAction?tLabels=", ups: "https://www.ups.com/track?tracknum=", fedex: "https://www.fedex.com/fedextrack/?trknbr=",
};
/** The carrier's own page for a number; null for a carrier the portal knows no page of, or no number. */
export const trackingLink = (carrier: Carrier | null, tracking: string | null): string | null =>
  (carrier && tracking && TRACK_AT[carrier] ? `${TRACK_AT[carrier]}${encodeURIComponent(tracking.replaceAll(" ", ""))}` : null);

/** The most characters of a tracking number (the table's check says the same). */
export const TRACKING_MAX = 40;
/** Mark as sent's two fields as typed, checked: a carrier on the list or none, and a tracking number of 8 to 40 letters, digits and spaces, or none. */
export function checkSent(input: { carrier: string; tracking: string }): { ok: true; carrier: Carrier | null; tracking: string | null } | { ok: false; field: "carrier" | "tracking"; error: string } {
  const carrier = CARRIER_CHOICES.find(([v]) => v === input.carrier)?.[0];
  if (!carrier) return { ok: false, field: "carrier", error: "Choose the carrier, or None." };
  const tracking = input.tracking.trim();
  if (tracking && !/^[A-Za-z0-9 ]{8,40}$/.test(tracking)) return { ok: false, field: "tracking", error: "A tracking number has 8 to 40 letters, digits and spaces." };
  return { ok: true, carrier: carrier === "none" ? null : carrier, tracking: tracking || null };
}

/** The books' product shipping is billed as: its id there, and the books it is of (`scope`: QuickBooks' company), as the slot `store.shippingProduct` answered them. */
export type ShippingProduct = { id: string; scope: string };
/** `store.shipping`, the club's choice: on or off, the flat amount an order, the extra for each heavy piece, and the product it is billed as, where the store is paid through books that need one. */
export const STORE_SHIPPING_KEY = "store.shipping";
export type ShippingSetting = { on: boolean; flatCents: number; heavyCents: number; product?: ShippingProduct };
export const NO_SHIPPING: ShippingSetting = { on: false, flatCents: 0, heavyCents: 0 };
/** The most either amount may be: $100.00. */
export const MAX_SHIP_CENTS = 10_000;

/** What a bag pays to ship: the flat amount, and the heavy extra for every piece of a heavy item. Null when an item in it can't ship, or it is empty. */
export function shipCents(lines: readonly { ships: ItemShips; quantity: number }[], s: ShippingSetting): number | null {
  if (lines.length === 0 || lines.some((l) => l.ships === "no")) return null;
  return s.flatCents + s.heavyCents * lines.reduce((n, l) => n + (l.ships === "heavy" ? l.quantity : 0), 0);
}

const and = (names: readonly string[]) => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** Why a bag can't be shipped, naming its pickup-only items, and what to do about the rest when there is any. */
export function pickupOnlyWords(names: readonly string[], more: boolean): string {
  return `${and(names)} can only be picked up.${more ? ` To ship the rest, order ${names.length === 1 ? "it on its own" : "them on their own"}.` : ""}`;
}

/** Where the US Postal Service delivers: the states, Washington DC, the territories and the military's three. */
export const US_STATES: readonly (readonly [code: string, name: string])[] = [
  ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"], ["CA", "California"], ["CO", "Colorado"], ["CT", "Connecticut"],
  ["DE", "Delaware"], ["DC", "District of Columbia"], ["FL", "Florida"], ["GA", "Georgia"], ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"],
  ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"], ["KY", "Kentucky"], ["LA", "Louisiana"], ["ME", "Maine"], ["MD", "Maryland"],
  ["MA", "Massachusetts"], ["MI", "Michigan"], ["MN", "Minnesota"], ["MS", "Mississippi"], ["MO", "Missouri"], ["MT", "Montana"], ["NE", "Nebraska"],
  ["NV", "Nevada"], ["NH", "New Hampshire"], ["NJ", "New Jersey"], ["NM", "New Mexico"], ["NY", "New York"], ["NC", "North Carolina"],
  ["ND", "North Dakota"], ["OH", "Ohio"], ["OK", "Oklahoma"], ["OR", "Oregon"], ["PA", "Pennsylvania"], ["RI", "Rhode Island"],
  ["SC", "South Carolina"], ["SD", "South Dakota"], ["TN", "Tennessee"], ["TX", "Texas"], ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"],
  ["WA", "Washington"], ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
  ["AS", "American Samoa"], ["GU", "Guam"], ["FM", "Micronesia"], ["MH", "Marshall Islands"], ["MP", "Northern Mariana Islands"], ["PW", "Palau"],
  ["PR", "Puerto Rico"], ["VI", "US Virgin Islands"],
  ["AA", "Armed Forces Americas"], ["AE", "Armed Forces Europe"], ["AP", "Armed Forces Pacific"],
];

/** The address on a parcel, as the form holds it and the order keeps it: `line2` empty when there is none. */
export type ShipAddress = { name: string; line1: string; line2: string; city: string; state: string; zip: string };
export const ADDRESS_FIELDS = ["name", "line1", "line2", "city", "state", "zip"] as const satisfies readonly (keyof ShipAddress)[];
/** The most characters of each written part (the table's checks hold the same number). */
export const ADDRESS_PART_MAX = 100;
export const NO_ADDRESS: ShipAddress = { name: "", line1: "", line2: "", city: "", state: "", zip: "" };

export type AddressErrors = Partial<Record<keyof ShipAddress, string>>;

/** A US address checked for its shape, its parts trimmed and its ZIP code written one way ("62701", "62701-1234"); or what each part needs, in words. Whether it exists isn't checked. */
export function checkAddress(a: ShipAddress): { ok: true; address: ShipAddress } | { ok: false; errors: AddressErrors } {
  const t = Object.fromEntries(ADDRESS_FIELDS.map((f) => [f, a[f].trim()])) as ShipAddress;
  const errors: AddressErrors = {};
  const need = (f: "name" | "line1" | "city", words: string) => {
    if (!t[f]) errors[f] = words;
    else if (t[f].length > ADDRESS_PART_MAX) errors[f] = `Use ${ADDRESS_PART_MAX} characters or fewer.`;
  };
  need("name", "Enter the name to put on the parcel.");
  need("line1", "Enter the street address.");
  if (t.line2.length > ADDRESS_PART_MAX) errors.line2 = `Use ${ADDRESS_PART_MAX} characters or fewer.`;
  need("city", "Enter the city.");
  if (!US_STATES.some(([code]) => code === t.state)) errors.state = "Choose the state.";
  const zip = /^(\d{5})(?:[- ]?(\d{4}))?$/.exec(t.zip);
  if (!zip) errors.zip = "A ZIP code has 5 digits.";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, address: { ...t, zip: zip![2] ? `${zip![1]}-${zip![2]}` : zip![1]! } };
}

const US_NAMES = new Set(["", "us", "usa", "u.s.", "u.s.a.", "united states", "united states of america"]);

/**
 * What the form starts with: the name, and the mailing address the portal holds when it is a US one. A state written in
 * full becomes its code, and one that isn't known, or a ZIP code of another shape, is left for the parent to fill in.
 */
export function startAddress(name: string, v: { line1: string; line2: string; city: string; region: string; postalCode: string; country: string }): ShipAddress {
  const start = { ...NO_ADDRESS, name: name.trim().slice(0, ADDRESS_PART_MAX) };
  if (!v.line1.trim() || !US_NAMES.has(v.country.trim().toLowerCase())) return start;
  const region = v.region.trim().toLowerCase();
  const cut = (s: string) => s.trim().slice(0, ADDRESS_PART_MAX);
  return { ...start, line1: cut(v.line1), line2: cut(v.line2), city: cut(v.city),
    state: US_STATES.find(([code, full]) => code.toLowerCase() === region || full.toLowerCase() === region)?.[0] ?? "",
    zip: /^\d{5}(-?\d{4})?$/.test(v.postalCode.trim()) ? v.postalCode.trim() : "" };
}

/** An address as its lines, for a page: the street, then the city, state and ZIP code. Text only. */
export const addressLines = (a: ShipAddress): string[] => [a.name, a.line1, a.line2, `${a.city}, ${a.state} ${a.zip}`].filter((l) => l !== "");
