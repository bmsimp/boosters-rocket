// What a plugin declares (docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 3). Plain data, and
// the core may import it: this file and ./index.ts are the only ones under src/plugins/ the core reads
// (tests/unit/plugin-boundary.test.ts). It imports nothing from a plugin.
import type { Permission } from "@/lib/permissions/registry";
import type { Effective } from "@/lib/permissions/effective";
import type { ParentCtx, StaffCtx } from "@/lib/guards";
import type { HealthLine } from "@/lib/health/report";
import type { DetailsEvents, DetailsOf } from "@/lib/families/events";
import type { GuardianEvents, GuardianOp, GuardianQueued } from "@/lib/families/guardian-events";
import type { Tx } from "@/lib/db/client";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import type { ReactNode } from "react";
import type { Viewing } from "@/lib/seasons/kinds";
import type { Requirement, RequirementFields, Standing, SubjectId, SubjectsAsked } from "@/lib/seasons/progress";
import type { ShippingProduct } from "@/lib/store/shipping-rules";

/** The setting that says which installed plugins are on: a list of their keys (read through ./index.ts). */
export const PLUGINS_ON_KEY = "plugins.on";

/**
 * The setting that says which accounting plugin was the last one on, its key, written as it is turned off
 * (src/lib/settings/turn-off.ts): whose links the core's records are read through while none is on (./index.ts).
 */
export const LAST_ACCOUNTING_KEY = "plugins.accounting.last";

/**
 * How the club's membership is laid out in its books, by customer type id (the QuickBooks connection spec, section 1):
 * flat, every member their own family, or layered, families with students and parents under them.
 */
export type MembershipShape =
  | { kind: "flat"; memberTypeIds: string[] }
  | { kind: "layered"; familyTypeId: string; studentTypeId: string | null; parentTypeId: string | null };

/** The links of the core's family and student records to the books' customers, both ways. */
export type LinkMaps = {
  customerOfFamily: Map<AppFamilyId, string>; familyOfCustomer: Map<string, AppFamilyId>;
  customerOfStudent: Map<AppStudentId, string>; studentOfCustomer: Map<string, AppStudentId>;
};

/** A family's own link: to a customer, none, or not known now (the books connected to another company than the records'). */
export type FamilyLinkState = { state: "linked"; customerId: string } | { state: "none" } | { state: "unknown" };

/**
 * What the books' plugin says of the core's records (slot `records.links`, slice P7): the company the records were
 * read from, the links of a family or student to its customer, and the membership shape. Read through
 * recordLinks() (./index.ts) from the accounting plugin that is on, or while none is, from the last one that was:
 * turning a plugin off keeps its links (section 5). A plugin that keeps no such links leaves it out.
 */
export type RecordLinks = {
  /** The company the roster cache was read from, or null. */
  rosterSource(tx?: Tx): Promise<string | null>;
  /** The company the records' links are read in: the roster's, or null while none, or while connected to another. */
  recordsCompany(tx?: Tx): Promise<string | null>;
  /** True while the books are connected to another company than the records'. */
  connectedToAnotherCompany(tx?: Tx): Promise<boolean>;
  linksOf(records: { families: readonly AppFamilyId[]; students: readonly AppStudentId[] }, tx?: Tx): Promise<LinkMaps>;
  customerOfFamily(familyId: AppFamilyId, tx?: Tx): Promise<string | null>;
  customerOfStudent(studentId: AppStudentId, tx?: Tx): Promise<string | null>;
  familyLinkState(familyId: AppFamilyId, tx?: Tx): Promise<FamilyLinkState>;
  /** The membership shape staff chose, or null. */
  shape(tx?: Tx): Promise<MembershipShape | null>;
};

/** One guardian row's membership, as the core asks whether anything could be sent for it. */
export type GuardianRowAsk = { guardianId: string; familyId: AppFamilyId | null };
/** What a staff member's save of a person's details was answered, from the books' plugin: words, a status, and the kept items the reader may compare. */
export type ContactSaid = { sentences: string[]; status?: "waiting" | "attention"; compare: string[] };

/**
 * The books' side of a saved guardian and of a person's details (slot `records.sends`, slice P7): whether anything
 * could be sent, the "being sent" locks held across the save and its at-once try, that try and its words, and what
 * the books hold for a person's memberships. Read from the same plugin as `records.links`; while it is off its event
 * handler queues nothing, so nothing is sent. A plugin that only reads its books leaves it out.
 */
export type RecordSends = {
  /** Whether anything could be sent for these memberships (a linked family, books with a parent type, or an item of theirs on the queue). */
  guardianMaySend(rows: readonly GuardianRowAsk[], tx?: Tx): Promise<boolean>;
  /** Runs `send` while every one of these rows' "being sent" locks is held, or answers null when one is held elsewhere. */
  whileGuardiansHeld<T>(guardianIds: readonly string[], send: (hold: Tx) => Promise<T>): Promise<T | null>;
  /** True while a change to one of these rows' Parent customers is waiting or stuck. */
  guardianChangeWaiting(tx: Tx, guardianIds: readonly string[]): Promise<boolean>;
  /** The family's own create on the queue: waiting, being sent now, or none. */
  familyCreateWaiting(tx: Tx, familyId: AppFamilyId): Promise<"queued" | "sending" | null>;
  /** Whether nobody holds the family's "being sent" lock now (taken shared to the end of `tx`). */
  familySendingFree(tx: Tx, familyId: AppFamilyId): Promise<boolean>;
  /** The at-once try after a save's commit, of what its event queued, while `hold` holds the rows' locks. */
  sendGuardianSaved(queued: readonly GuardianQueued[], op: GuardianOp, o: { hold: Tx; rosterWaitMs?: number }): Promise<GuardianQueued[]>;
  /** What became of each row's Parent customer, in words. */
  guardianSentWords(sent: readonly GuardianQueued[], op: "grant" | "remove" | "rename", who: string): Promise<string[]>;
  /** The import's link of a guardian row to its Parent customer, in the import's transaction: false when any rule fails now. */
  linkImported(tx: Tx, l: { guardianId: string; familyId: AppFamilyId; familyCustomer: string | null; customerId: string; linkedBy: string; pressId: string },
    o: GuardianOp): Promise<boolean>;
  /** Where the books stand for each membership's own Parent customer, in words, by guardian row. */
  guardianStandings(rows: readonly { guardianId: string; familyId: AppFamilyId | null; name: string; open: boolean }[]): Promise<Map<string, string>>;
  /** The kept differences of these rows' details, by guardian row. */
  keptContactsOf(guardianIds: readonly string[]): Promise<Map<string, string>>;
  /** Whether a family's pages stand now (a shape that holds, the roster's company read). */
  familyPagesStand(): Promise<boolean>;
  /** A staff save of a person's details: its at-once try after the commit, and what became of it, in words. */
  contactSaved(of: DetailsOf, itemIds: readonly string[], op: GuardianOp & { staffUserId: string }, whose: "person" | "family",
    o: { mayCompare: boolean; whoCompares: string }): Promise<ContactSaid>;
};

/**
 * A plugin's kind. One plugin of kind "accounting" is on at a time, and one of kind "signing" (an outside system that
 * shows and seals a document: docs/superpowers/specs/2026-12-21-signing-design.md, section 5). One of kind "store" is on
 * while the club's store is there (docs/superpowers/specs/2026-11-29-store-plugin-design.md) or families pay their dues
 * on it (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, section 4), so two may be on, one for each;
 * "integration" makes room for later ones.
 */
export type PluginKind = "accounting" | "integration" | "store" | "signing";

/**
 * The optional abilities of an accounting system (section 7 of the app-owned families spec). Every accounting plugin
 * must connect, disconnect, list customers, read a customer's invoices, balance and Pay links, and list products; these
 * it declares when it can. A button that needs one is drawn only while the plugin that is on declares it.
 */
export const ACCOUNTING_ABILITIES = [
  "customer.create", "customer.rename", "customer.move", "customer.makeInactive",
  "contact.update", "email.update", "invoice.create", "invoice.void",
] as const;
export type AccountingAbility = (typeof ACCOUNTING_ABILITIES)[number];

/** A page's query string, as Next.js gives it: untrusted. */
export type PageSearch = Promise<Record<string, string | string[] | undefined>>;

/**
 * A system's mark for its tile (src/app/staff/(app)/settings/integration-logo.tsx): the vendor's own file under
 * public/integrations/, unaltered, its size in px, and `roomy` for a mark its owner asks to keep more space around.
 */
export type PluginLogo = { src: string; size: number; roomy?: true };

/** How an accounting system is offered and listed, in its own words, with its own mark. */
export type AccountingOffer = {
  logo: PluginLogo;
  /** Under its name in setup's Your books step. */
  setupHint: string;
  /** Beside its Turn on button on Integrations, while no accounting system is on. */
  turnOnHint: string;
  /** What the portal does with it: its row on Integrations. */
  does: string;
  /** Its own Settings page. */
  href: string;
  /** Where an Admin goes to connect it, once it is turned on. */
  connectHref: string;
};

/** How the screens name the books of the plugin that is on: "QuickBooks", "customer", "customers". */
export type BooksNouns = { books: string; customer: string; customers: string };

/**
 * A permission the plugin names, with whether it is Admin-only. Its name is in the registry
 * (src/lib/permissions/registry.ts, and ADMIN_ONLY when it is) and its words and area in src/lib/permissions/words.ts,
 * as every permission's; tests/unit/plugin-manifest.test.ts holds the two to each other. `own`: the plugin brings it of
 * its own (QuickBooks' Balances), so the roles checklist leaves it out while the plugin is off
 * (permissionsHiddenWhileOff(), ./index.ts); false for a core permission the plugin uses (the store's, in Stripe's).
 */
export type PluginPermission = { name: Permission; adminOnly: boolean; own: boolean };

/** A page the plugin brings: a staff menu entry, a parent tab, a Settings page or a page of its own, by address. */
export type PluginPage = { path: string; door: "staff" | "parent"; permission: Permission | null };

/** A job the worker runs for the plugin, by the name its runs are recorded under (`job_run.job`). */
export type PluginJob = { name: string; due: string };

/** A new family, as the Families pages send it: `typeQboId`, the member type chosen, in books with several. */
export type AddFamilyAsk = { role: "family" | "member"; name: string; typeQboId: string | null };
/**
 * For a caller that must remember the record an add makes (a family's registration, src/lib/registration/staff.ts):
 * called with the new record's id inside the transaction that saves it, before anything goes to the books, so an add
 * stopped at any moment leaves the record and the memory of it, or neither. Every way of adding calls it.
 */
export type OnSaved = { saved?: (tx: Tx, id: string) => Promise<void> };
/** Who is adding, and whether they may also make the family in the books (the linking permission). */
export type AddOp = OnSaved & {
  actor: { door: "staff"; id: string; label: string }; ip: string | null; permission: string; staffUserId: string; showAmounts?: boolean; mayLink: boolean;
  /** For a student: the family page's form pressed was the one for a family linked to the books (the core's way ignores it). */
  asLinked?: boolean;
};
/** What an add answers: the result shape of every staff action. `offer`: a free name, for a name that is taken. */
export type AddResult =
  | { ok: true; message: string; unlinked?: true; queued?: true; status?: "waiting" | "attention" }
  | { ok: false; errors: string[]; offer?: string };

/**
 * A change staff make in the portal only, to a family with no link or a student with none, as the page sent it: the
 * app's ids, each a uuid (stage 3's slice 9d).
 */
export type PortalChange =
  | { op: "add_student"; familyId: string; name: string }
  | { op: "rename_family"; familyId: string; name: string }
  | { op: "deactivate_family"; familyId: string }
  | { op: "rename_student"; studentId: string; name: string }
  | { op: "deactivate_student"; studentId: string }
  /** Made active again (issue #254): a family with the students ticked, under `name` when its own is taken; or one student. */
  | { op: "activate_family"; familyId: string; studentIds: string[]; name: string | null }
  | { op: "activate_student"; studentId: string };
/** Who changes a record from the Families pages: the staff member, the permission and whether they may see amounts. */
export type ChangeOp = { actor: { door: "staff"; id: string; label: string }; ip: string | null; permission: string; staffUserId: string; showAmounts?: boolean };

/** A parent tab a plugin brings: drawn after the tab whose address is `after`, with its icon in parent-tabs.tsx. */
export type PluginParentTab = { href: string; label: string; after: string };

/**
 * What a plugin adds to a family's Home (slot `parent.homeCards`), each part drawn by the core where it goes and nothing
 * where it is null: `lede`, a quiet line under the family's name; `todoNote` over To do and `todoRows` at its top;
 * `todoOpen`, how many rows those are, and `figures`, whether there are figures at all (To do's empty line says
 * "Nothing to do right now" with them, "Nothing to sign or do right now" without); `side`, a card beside the lists.
 * Server components, given only what they show.
 */
export type HomeCards = { lede: ReactNode; todoNote: ReactNode; todoRows: ReactNode; todoOpen: number; figures: boolean; side: ReactNode };

/** A group of the staff menu (src/app/staff/(app)/staff-menu.ts) a plugin's page may join. */
export type StaffMenuGroup = "Families" | "Season" | "Money";

/**
 * A page the plugin puts in the staff menu, its group's hub and the tab bar (slice P3): shown only to someone who holds
 * every permission in `needs` (its page's guard, and any second permission the page checks itself), and only while the
 * plugin is on. `after`: the core entry it follows in its group (the group's end when left out). `about`: its one line
 * on the group's hub.
 */
export type PluginMenuEntry = { group: StaffMenuGroup; href: string; label: string; about: string; needs: readonly Permission[]; after?: string };

/** A line of the staff home's Today box: a count in words, what it means, and the way to it. `late`: it needs a person now. */
export type HomeLine = { key: string; words: string; detail: string; href: string; link: string; late?: true };

/** A warning on the staff home, after the core's own: a title, each problem in words with its fix, and the way to its settings. */
export type HomeWarning = { key: string; title: string; problems: { key: string; text: string; fix: { href: string; label: string } | null }[]; fix: { href: string; label: string } };

/** One of the worker's runs that this wake made: its job's name, and whether it worked. */
export type JobRan = { job: string; ok: boolean };

/**
 * What an outside source says of a volunteer requirement for one family or student (slice P5): a buy-out, for
 * QuickBooks. `standing` is how the requirement reads while credit hasn't met it ("Buy-out invoiced", "Paid instead");
 * `settled` means it needs no credit, so the credit it would have taken flows on to the family's other requirements.
 */
export type OutsideCredit = { standing: Standing; settled: boolean };

/**
 * A choice to pay instead of volunteering, as the parent's Volunteer page lists it (slice P5): words and an amount, the
 * requirement's id and the choice key its own page is found by (within the session's family again), and nothing else.
 */
export type VolunteerOffer = {
  requirementId: string; key: string; title: string;
  /** "Your family", or the student's name. */
  who: string;
  /** How the requirement stands, in the season's words. */
  standing: string;
  /** What paying instead would cost now, while it can be chosen; null once a buy-out stands (the page then offers to see it). */
  amountCents: number | null;
};

/**
 * A plugin's status on Settings (slot `settings.status`): the words with their tone, `done` (working or set), `due`
 * (needs attention) or `neutral` (off or not set up), and a second label beside its name ("Sandbox"), or null.
 */
export type SettingsStatus = { status: { tone: "done" | "due" | "neutral"; words: string }; badge: string | null };

/**
 * A requirement's page, as the core hands it to a box the books add there (slot `seasons.requirementBoxes`): the
 * requirement's id and who it is asked of, its unit, the tag of the books' company the page was drawn with, and whether
 * the person may change the season.
 */
export type RequirementBoxAsk = { requirementId: string; appliesTo: "family" | "student"; unit: "shifts" | "hours" | null; rosterTag: string; canChange: boolean;
  /** Whether the person may bill families in the books (Finance.Invoices.ReadWrite). */
  mayBill: boolean };

/**
 * A date a plugin puts on a family's calendar (slot `calendar.items`, the calendar spec's slice C6): a day, words and
 * where it opens, and nothing else. No amount, ever: the calendar and its private link carry words only ("Payment due:
 * Spring trip deposit (Invoice 1042)"). `key` is stable from one read to the next (the feed's UID), and unique among the plugin's items; the
 * core leads it with the plugin's own key.
 */
export type PluginCalendarItem = {
  key: string;
  /** The day it falls on, YYYY-MM-DD, the club's date. */
  on: string;
  title: string;
  /** What it is, for the row's words: a payment. */
  kind: "payment";
  /** Where it stands, with its words: "To pay", "Paid". */
  state: "todo" | "done";
  stateWords: string;
  /** The parent page it opens. */
  href: string;
};

/**
 * An event of a calendar outside the portal (slot `calendar.sources`, docs/superpowers/specs/2026-12-21-outside-calendars-design.md,
 * section 2), the same for every family. Its words are someone else's: plain text, drawn as text alone.
 */
export type OutsideEvent = {
  /** Stable from one read to the next; the last part of its page's address. */
  key: string;
  /** The name staff gave the calendar. */
  calendar: string;
  /** Empty when the calendar gives none. */
  title: string; place: string; details: string;
  /** On the club's clock: days as YYYY-MM-DD, times as "HH:MM". A timed event may have no end, and is then on one day. */
  startsOn: string; endsOn: string; allDay: boolean; startsAt: string | null; endsAt: string | null;
  cancelled: boolean; readAt: Date;
};

/**
 * One item of a store's catalog, as its plugin reads it (slot `store.catalog`): the source's own id, its words as text
 * (stored and drawn as text only, never as HTML, a URL or CSS), and its sizes. A price is whole cents; `stock` null is
 * not counted by the source.
 */
export type StoreCatalogItem = {
  sourceId: string;
  name: string;
  description: string;
  /**
   * `stock`: how many the source has, null when it doesn't count them, or left out when the source keeps no stock at
   * all (Stripe), so the count staff keep in the portal stays as it is.
   */
  options: readonly { sourceId: string; name: string; priceCents: number; stock?: number | null }[];
  /**
   * The item's photo at the source: an https address on the source's own hosts (`ownsPhotoHost`), or null when the item
   * has none, which takes the portal's copy away. Left out, the plugin says nothing of its photo (it gives none, or one it
   * can't hand on), and nothing changes. No page links to it: the store job copies it into the portal, which serves its
   * copy as it serves the portal store's own photos (src/lib/store/photo-copy.ts). Not for a plugin with
   * `portalAdditions`, where staff set the photo: the two would replace each other's.
   */
  photoUrl?: string | null;
};

/**
 * One order, as the core hands it to the store's plugin to be paid (slot `store.checkout`): the portal's reference (an
 * opaque id), its lines (each with the source's id of its size, or null for the portal's own store, its words, quantity
 * and price) and the total, and where the payment page sends the family back. `forName` is a student's first name, or
 * "The family"; null for a buyer in the public shop, of whom the plugin is told nothing, so it writes no note. Never a family id, a name of the family or an email: the family types its own on the payment page.
 */
export type StoreCheckoutOrder = {
  reference: string;
  lines: readonly { optionSourceId: string | null; itemName: string; optionName: string; quantity: number; priceCents: number; forName: string | null }[];
  totalCents: number;
  /** What a discount code takes off its lines, already off `totalCents`; null for none. Only a plugin that `takesCodes` is given one. */
  discount: StoreCheckoutDiscount | null;
  /** What shipping it costs, in `totalCents` with the lines; null for an order to pick up. Only a plugin that `ships` is given one. */
  shipCents: number | null;
  /**
   * Where the parcel goes, for an order to ship whose sales tax the plugin works out by it (`taxesByAddress`); null for
   * every other. For the tax alone: never kept by the plugin, logged, or put in an error.
   */
  shipTo: { name: string; line1: string; line2: string; city: string; state: string; zip: string } | null;
  returnUrl: string;
  /**
   * How long the payment page may be paid on, in milliseconds, for a buyer in the public shop, whose order holds its
   * stock for minutes; null for the plugin's own day. A plugin whose service can't end a page by itself passes it over:
   * the core closes the order through `store.orders`' `cancel`.
   */
  holdMs: number | null;
};

/**
 * What a discount code takes off an order, as its plugin is told: the code's word, to name it by on the payment page, the
 * cents in all, and how they split over the lines it is for (splitDiscount(), src/lib/store/rules.ts), which add up to
 * them: `line` is the line's place in the order's `lines`, `itemSourceId` its item's id at the source, and `cents` may be
 * 0. Never the code's id, its rules or its uses.
 */
export type StoreCheckoutDiscount = { words: string; cents: number; on: readonly { line: number; itemSourceId: string | null; cents: number }[] };

/**
 * What the store's plugin answers a checkout with: its payment page and its own id for the order, or why not, in words.
 * `url` null: the page is still being made (QuickBooks' invoice, made through its write queue), so the family goes to
 * the order's own page, which shows the page once the plugin has it. `because`: a fixed word for the audit log, when
 * the club must change something at the source; for a code, the family is then told the core's own words for it,
 * not `words` (CODE_CANT_BE_USED, src/lib/store/code-words.ts).
 */
export type StoreCheckoutAnswer = { ok: true; url: string | null; providerRef: string } | { ok: false; words: string; because?: "key_cannot_make_discounts" | "key_cannot_make_customers" };

/** How often a catalog is read by the worker, for a source whose reads are metered. Each is the least time between tries. */
export type StorePace = {
  /** While at least one of its items is shown to families. */
  shownMs: number;
  /** While none is. */
  hiddenMs: number;
  /** The longest wait after failures in a row, each wait twice the last (never less than the two above). */
  failedMaxMs: number;
  /** What would be read now (QuickBooks: the company, while it can be read; null otherwise): when it differs from the last try's, it is read at once. */
  scope(): Promise<string | null>;
  /**
   * In the transaction that saves a read, before its other locks: whether `scope` is still what would be read, held so
   * until it ends (QuickBooks: the roster lock, shared, which a change of company takes alone).
   */
  still(tx: Tx, scope: string): Promise<boolean>;
};

/**
 * How the store's orders stood before a source was asked for its counts (`at`, by the database's clock): the open ones
 * surely in its counts by then, the other open ones, and those lately closed. Their ids never leave the server.
 */
export type StoreCountsBefore = { at: string; inCount: readonly string[]; open: readonly string[]; closed: readonly string[] };
/** A source's counts by its items' ids, when they were asked for (by the database's clock), and what was asked (QuickBooks: the company). */
export type StoreAnswer = { at: string; scope: string; counts: ReadonlyMap<string, number> };
/** How many of an item are left to promise, never too many; `sure` false when it may be too few for a moment, and so is never kept. */
export type StoreLeft = { left: number; sure: boolean };
/**
 * How many are left of what a source counts. `before` is read before the source is asked; `left`, in the transaction
 * that uses the answer and holds the sizes' rows in id order, is what is left of each item to promise, from the newest
 * answer there is; `fresh` asks the source for these items alone, at checkout: those it counts and sells now, or null
 * when it couldn't be asked.
 */
export type StoreCounts = {
  before(): Promise<StoreCountsBefore>;
  left(tx: Tx, before: StoreCountsBefore, answer: StoreAnswer): Promise<Map<string, StoreLeft>>;
  fresh(sourceIds: readonly string[]): Promise<StoreAnswer | null>;
};

/** A store item's change at its source, on Store items (the slot `store.changeItem`). */
export type StoreItemChange = { state?: ReactNode; open?: { label: string; param: string; value: string; drawer: ReactNode } };

/** What the source says of one of its items, for Store items' table (slot `store.itemFacts`): its category and its sales tax, as text. */
export type StoreItemFacts = { category: string | null; taxable: boolean | null };

/** An item changed at the source from the portal, as the source answered; `retired`: made inactive there. */
export type StoreChangedItem = { name: string; description: string; priceCents: number | null } | "retired";

/** A product a store item's sales go to in the books (slot `store.itemProducts`): its id in the books and its name, as text. */
export type StoreItemProduct = { value: string; label: string; active: boolean };

/**
 * The product a portal item is tied to (`portalLinks`), its words as the store keeps them, its category, and whether the newest list
 * kept says it can be sold, or why not: no longer in the list, inactive, of a kind the store doesn't sell, with no
 * price, or with no name that can be shown.
 */
export type StorePortalLink = { product: string; name: string; description: string; category: string | null; sold: boolean; unsold: "missing" | "inactive" | "kind" | "price" | "name" | null };

/**
 * A dues payment as the core hands it to the payment service (the slot `dues.checkout`): the reference to carry (the
 * payment's id), its lines (what each is for, a student's first name in it, and its cents), the online fee as a line of
 * its own (0 for none), the total, and where the payment page sends the family back. Never a family id, a name of the
 * family or an email: the parent types their own on the payment page.
 */
export type DuesCheckout = { reference: string; lines: readonly { title: string; cents: number }[]; feeCents: number; totalCents: number; returnUrl: string };
/** The payment page and the service's own id for the payment, or why there is none, in words. */
export type DuesCheckoutAnswer = { ok: true; url: string; providerRef: string } | { ok: false; words: string };
/**
 * Where a dues payment stands at its service. `clearing`: a bank payment on its way, which can still fail. `paid` and
 * `refunded` carry the cents it took and gave back since: less taken than the total is never read as paid, and `refunded`
 * is all of it given back (a part given back is `paid` with `refundedCents`). `expired`: closed, and nothing can be paid on it.
 */
export type DuesPaymentStanding = { state: "open" } | { state: "clearing" } | { state: "expired" } | { state: "paid" | "refunded"; takenCents: number; refundedCents: number };

/** Where an order stands at its source: paid, refunded after paying, given up (expired or cancelled there), or still open. */
export type StoreOrderState = "paid" | "refunded" | "expired" | "open";
/**
 * What the source says of one order: its state, and for a paid or refunded one the amount it took in cents (null when
 * it can't say). An amount below the order's total is never marked paid (a part payment is for the treasurer).
 * `taxCents`: the sales tax in that amount, added or already in the prices, as the source gives it; 0 only when it says
 * there was none, and null or left out when it doesn't say. Never worked out here.
 */
export type StoreOrderStanding = { state: StoreOrderState; paidCents: number | null; taxCents?: number | null };

/* ---- A signing service (docs/superpowers/specs/2026-12-21-signing-design.md, section 5) ---- */

/** Why a call to a signing service failed, as a short code: never the service's own words, which may hold anything. */
export type SigningFailure = "timeout" | "unreachable" | "unauthorized" | "not_found" | "rate_limited" | "refused" | "server" | "bad_answer" | "too_large" | "unexpected";
export type SigningAnswer<T> = { ok: true; value: T } | { ok: false; code: SigningFailure };
/** `page`: someone is waiting for a page, so the service gives up sooner than for the worker or a staff action. */
export type SigningWait = { page?: boolean };

/**
 * Where one guardian signs: the address of the service's own frame, which holds that guardian's credential and nobody
 * else's. `origin` is the only place the frame's messages are believed from, and `finished` the words (its message's
 * `action`) that mean this guardian is done there, on which the page asks the server to read the document.
 */
export type SigningPlace = { url: string; origin: string; finished: readonly string[] };

/** What a document's own record says, read from the service just now. */
export type SigningReading = {
  /** "gone": it can't be signed any more, is no longer there, or isn't the request's own; the request goes back to not opened. */
  state: "waiting" | "signed" | "complete" | "declined" | "gone";
  /** The service's own word for it, kept as read. */
  status: string;
  /** When each signer signed (ISO), by the service's id of them; null for one who hasn't. */
  signedAt: ReadonlyMap<string, string | null>;
  anySigned: boolean;
  completedAt: string | null;
  /**
   * The signing place of one signer, from this reading: null unless the document still names them as the portal made
   * it. It holds a credential, so it is never stored, and handed only to that signed-in guardian.
   */
  signingPlace(signer: { recipientId: string; name: string; email: string }): SigningPlace | null;
};

/** What staff's template is, once the service says documents can safely be made from it. */
export type SigningTemplate = { templateId: string; title: string; updatedAt: string; signerRoles: 1 | 2 };

/** A document to make for one request: the names to fill in, and who signs, in order. */
export type SigningAsk = {
  /** The request's own id, which the document carries, so one an earlier try left behind is found again. */
  requestId: string;
  templateId: string; signerRoles: 1 | 2; appliesTo: "family" | "student";
  title: string; subjectName: string; signers: readonly { name: string; email: string }[]; timeZone: string;
  /** Called as soon as the document exists, so it can be found whatever happens next. False: the portal no longer wants it, and it is deleted. */
  started(documentId: string): Promise<boolean>;
};
export type SigningMade =
  /** `recipientIds`: the service's id of each signer, in the order of `ask.signers`. */
  | { kind: "made"; documentId: string; status: string; templateUpdatedAt: string; recipientIds: string[] }
  /** One an earlier try left, holding a signature or complete: taken up again, never made twice. */
  | { kind: "found"; documentId: string; status: string; complete: boolean; signers: { recipientId: string; name: string; email: string; signed: boolean }[] }
  /** "template": staff must mend or attach the template again. "service": it couldn't be asked just now, and nothing it made is left. */
  | { kind: "refused"; why: "template" | "service" };

export type SigningFileKind = "sealed_pdf" | "certificate_pdf" | "audit_log_pdf" | "audit_log_json";
/** The proof files of a complete document, all of them or none, with each original PDF's bytes to hash. */
export type SigningEvidence = {
  files: { kind: SigningFileKind; position: number; itemId: string | null; bytes: Buffer }[];
  originals: { itemId: string; bytes: Buffer }[];
  completedAt: string | null;
};

/**
 * A signing service, all it is asked for. The core keeps the consent, the requests and their states, the matrix, the
 * reminders, the evidence and the copies, and its rules hold whichever service is on: a state comes only from `read()`,
 * never from a notice or a frame's message; nothing is made before the guardian agreed to sign electronically; a signing
 * place goes only to its own guardian. Each call answers in codes, notes its outcome for the service's Health line, and
 * takes the connection's settings as they are at that moment.
 */
export type SigningService = {
  /** Connected, with a key it can use: families can sign with it. */
  ready(): Promise<boolean>;
  /** Its templates for staff to pick from, or null when they can't be listed. */
  templates(): Promise<{ id: string; title: string }[] | null>;
  /** The template staff picked or pasted, checked, or in sentences for staff what the portal still needs of it. */
  checkTemplate(typed: string, appliesTo: "family" | "student"): Promise<{ ok: true; template: SigningTemplate } | { ok: false; errors: string[] }>;
  /** How staff set a template up there, beside the choice of one. */
  templateHelp(appliesTo: "family" | "student"): Promise<ReactNode>;
  /** Makes the document, names filled in and the service's own emails off. */
  makeDocument(ask: SigningAsk, o: SigningWait): Promise<SigningMade>;
  /** `requestId`: the request it should carry; null for a document the portal has let go of, whose being gone is no failure. */
  read(documentId: string, o: SigningWait & { requestId: string | null }): Promise<SigningAnswer<SigningReading>>;
  /** "delete" for one nobody has signed, "cancel" for one somebody has (`reason` is the club's own sentence, no names). Never asked for a complete one. */
  withdraw(documentId: string, how: "delete" | "cancel", o: SigningWait & { reason: string }): Promise<SigningAnswer<null>>;
  /** Everything it holds as the proof of a complete document; "not_complete" when it isn't. */
  evidence(documentId: string, requestId: string): Promise<{ ok: true; value: SigningEvidence } | { ok: false; code: SigningFailure | "not_complete" }>;
  /** Asks it to finish a document everyone signed. Left out by one that never needs asking. */
  sealAgain?(documentId: string): Promise<SigningAnswer<null>>;
  /** Told after the worker's pass over the open forms, for its Health line. */
  asked?(): Promise<void>;
};

/** How a signing service is offered and listed on Integrations, in its own words, with its own page. */
export type SigningOffer = {
  /** Beside its Turn on button, while no signing service is on. */
  turnOnHint: string;
  /** What the portal does with it: its row once it is on. */
  does: string;
  /** Its own Settings page. */
  href: string;
  /** Where an Admin goes to connect it, once it is turned on. */
  connectHref: string;
};

/** How a plugin of kind "integration" is offered and listed on Integrations, in its own words, with its own page. */
export type IntegrationOffer = {
  /** Its name inside a sentence or a button: "outside calendars". */
  inWords: string;
  /** Beside its Turn on button, while it is off. */
  turnOnHint: string;
  /** What the portal does with it: its row once it is on. */
  does: string;
  /** Its own Settings page, where an Admin goes once it is turned on. */
  href: string;
  /** Said on Integrations once it was turned off, when its page is gone. */
  offWords: string;
};

/**
 * The places on core screens a plugin fills (section 3, "Slots"). Each takes only what the core gives it. A slot no
 * plugin fills draws nothing, or, where the core has a way of its own, takes the core's. They join here in the slices
 * that make them (P2 to P6).
 */
export type Slots = {
  /**
   * Add a family, add a student (slice P2): how a new record is made. The core's own way saves the record and sends
   * nothing (src/lib/families/by-hand.ts); an accounting plugin's is its books' flow, today's for QuickBooks. Every
   * argument comes from the browser and is checked again inside. `rosterTag`: the tag of the books' company the page was
   * drawn with, which the core's way doesn't read.
   */
  "families.howToAdd": {
    family(ask: AddFamilyAsk, rosterTag: string, o: AddOp): Promise<AddResult>;
    student(familyId: string, name: string, rosterTag: string, o: AddOp): Promise<AddResult>;
  };
  /**
   * The Families pages' own changes while the plugin is on (slice P7): a record with no link changed in the portal
   * only, by the books' rules (the roster's company and lock), and a student moved, sent on for a linked one. Each
   * answers as an add does. With no books, or books that fill neither this nor `families.howToAdd`, the core's ways
   * (src/lib/families/by-hand.ts) are taken instead (familiesByHand(), ./index.ts).
   */
  "families.howToChange": {
    inPortal(ask: PortalChange, rosterTag: string, o: ChangeOp): Promise<AddResult>;
    move(studentId: string, toFamilyId: string, rosterTag: string, o: ChangeOp): Promise<AddResult>;
  };
  /**
   * Every save of a core record (slice P6): a guardian's row (src/lib/families/guardian-events.ts) and a person's or a
   * family's details (src/lib/families/events.ts), called inside the save's own transaction. The plugin queues its
   * writes to the books there and answers them; with no plugin on, nothing is queued.
   */
  "records.events": DetailsEvents & GuardianEvents;
  /** The books' side of a saved guardian and of a person's details (slice P7): read from the plugin that is on, or the last one that was. */
  "records.sends": RecordSends;
  /** What the books say of the core's records (slice P7): read from the plugin that is on, or the last one that was. */
  "records.links": RecordLinks;
  /**
   * The payment kind (slice P5): how a payment requirement is met from the books, in place of marks by hand. Asked by
   * the app's own ids, keyed by pairKey() (src/lib/seasons/kinds.ts); `asked` null is everyone, for staff. Marks made by
   * hand still count beside it (src/lib/seasons/by-hand.ts).
   */
  "seasons.paymentSource": {
    standings(ask: { requirements: readonly Requirement[]; asked: SubjectsAsked | null; viewing: Viewing }): Promise<Map<string, Standing>>;
    /** How a payment requirement reads for someone the books hold nothing about yet. */
    nothingYet(): Promise<(requirement: RequirementFields) => Standing>;
    /**
     * When the books' figures of each of these families were last read (slice P7), for the due reminders, which never
     * remind from figures too old to tell. A family with none read is left out, or null.
     */
    figuresReadAt(familyIds: readonly AppFamilyId[]): Promise<Map<AppFamilyId, Date | null>>;
  };
  /**
   * A requirement's staff page (slice P7): `payment`, the "Paid by" box of a payment requirement while payments are met
   * by the books; `volunteer`, the "Paying instead" box of a volunteer requirement, drawn while the plugin offers buy-outs
   * (`volunteer.requirementOffers`). Server components, each given only what it shows.
   */
  "seasons.requirementBoxes": {
    payment(ask: RequirementBoxAsk): Promise<ReactNode>;
    volunteer(ask: RequirementBoxAsk): Promise<ReactNode>;
  };
  /**
   * What waiving a payment leaves behind in the books (the billing spec, section 7), for staff: one plain sentence for
   * each family or student it is so for, by the app's own id, said in the waiver's Drawer before the press. For the
   * progress page alone, which shows it to staff who may see amounts owed.
   */
  "seasons.waiveNotes": (requirementId: string) => Promise<ReadonlyMap<string, string>>;
  /**
   * Volunteering's counts (slice P5): what an outside source says of volunteer requirements, keyed by `key`. Read from
   * every installed plugin that fills it, on or not (section 5: a paid buy-out is a settled fact in the plugin's own
   * table, still counted while it is off); `on` says whether this plugin is on, and while it isn't it answers only what
   * is settled, read with no call to the books.
   */
  "volunteer.creditSources": {
    bought(requirementIds: readonly string[], asked: SubjectsAsked | null, key: (requirementId: string, subject: SubjectId) => string,
      o: { on: boolean; tx?: Tx }): Promise<Map<string, OutsideCredit>>;
  };
  /**
   * A volunteer requirement's offer (slice P5): the buy-outs the current season gives the session's family, for its
   * Volunteer page. Handed `ctx.familyId` from the session alone. Only while the plugin is on.
   */
  "volunteer.requirementOffers": {
    mine(ctx: { familyId: AppFamilyId; parentId: string }): Promise<VolunteerOffer[]>;
  };
  /**
   * The family's own dates it adds to the family's calendar (the calendar spec's slice C6): handed the family from the
   * session (ctx.familyId) or from a calendar link's own row, and the days asked about (YYYY-MM-DD, from and to, both
   * included), and only while the plugin is on. Only that family's items, words only, never an amount. Parent code: it
   * runs for the family's pages and its feed alike, and never asks an outside system (a feed is fetched every few minutes).
   */
  "calendar.items": (ask: { familyId: AppFamilyId; from: string; to: string }) => Promise<PluginCalendarItem[]>;
  /**
   * Events from calendars outside the portal, the same for every family. It is never told who is asking, and asks the
   * outside nothing: it answers from what the plugin has stored. `items` are those that touch the days from `from` to
   * `to`, both included, their `details` left empty where they are long; `one` is null for a key it doesn't know. Read by src/lib/calendar/outside.ts alone. Parent code.
   */
  "calendar.sources": {
    items(ask: { from: string; to: string }): Promise<OutsideEvent[]>;
    one(key: string): Promise<OutsideEvent | null>;
  };
  /** The parent bar's tabs it brings (slice P4): Payments, after Calendar. None while it is off. */
  "parent.tabs": readonly PluginParentTab[];
  /**
   * What it adds to Home for the session's family (slice P4), handed `ctx.familyId` and nothing else, and only for a
   * family the portal may show (loadMyFamily()). Read before the season, so a stale money row is brought up to date
   * before the season's payment lines are worked out from it. Parent code.
   */
  "parent.homeCards": (familyId: AppFamilyId) => Promise<HomeCards>;
  /**
   * The words a parent reads when their phone or address is saved (slice P4): the books' plugin's, for a change sent on
   * to the books. With none on, the core says "Saved." and nothing more. `whose`: the person's details, or the family's.
   */
  "parent.contactSaved": (familyId: AppFamilyId, whose: "person" | "family") => Promise<string>;
  /**
   * Its status on Settings (slice P7): its row on the Integrations page, the rail and the Overview, given the Health
   * page's lines, read once a request, so the row takes in its own Health line.
   */
  "settings.status": (health: readonly HealthLine[]) => Promise<SettingsStatus>;
  /**
   * The Families pages while the plugin is on (slice P7): the list (`typed`, what was typed to find a family) and a
   * family's page (its record found by the page first), each with what the books hold. The core's pages guard them
   * and draw their own with no books.
   */
  "staff.familyPages": {
    /** `show`: which of the portal's own family records are listed, the active ones, the inactive ones or all. */
    list(o: { ctx: StaffCtx; typed: string; show: "active" | "inactive" | "all" }): Promise<ReactNode>;
    family(o: { ctx: StaffCtx; familyId: AppFamilyId }): Promise<ReactNode>;
  };
  /**
   * The Balances page (the Xero spec, section 5): what each family owes, from these books. The core's page is a thin one
   * that guards it (requireBooksPage(), Finance.Balance.Read); `searchParams` is the address's own, untrusted.
   */
  "staff.balances": (o: { ctx: StaffCtx; searchParams: PageSearch }) => Promise<ReactNode>;
  /**
   * The Accounting links page (the Xero spec, section 5): which family is which customer in these books. Guarded by the
   * core's thin page (Accounting.Link.ReadWrite, and Roster.Read beside it).
   */
  "staff.links": (o: { ctx: StaffCtx; searchParams: PageSearch }) => Promise<ReactNode>;
  /**
   * The parent's Payments page (the Xero spec, section 5), for the session's family (`ctx.familyId`) and no other: the
   * core's thin page guards it with requireParentPage(). Parent code.
   */
  "parent.payments": (ctx: ParentCtx) => Promise<ReactNode>;
  /** The staff menu, its group hubs and the phone's tab bar (slice P3): the plugin's pages, each for whom may open it. */
  "staff.menu": readonly PluginMenuEntry[];
  /**
   * The staff home (slice P3): `today`, its lines in the Today box, before the core's; `warnings`, its notices after the
   * core's. Each reads only counts, and only what the person `e` may act on.
   */
  "staff.homeLines": {
    today(e: Effective): Promise<HomeLine[]>;
    warnings(e: Effective): Promise<HomeWarning[]>;
  };
  /**
   * A store's catalog (the store spec, section 4): every item it sells, with its sizes, prices and stock, which the core
   * copies into its own tables (src/lib/store/sync.ts), so no parent page asks the source anything. `manageUrl`: where
   * staff change items and prices at the source.
   */
  "store.catalog": {
    /** `asked`: staff pressed for it; otherwise it is the worker's. `now` is the read's own time. */
    read(o: { asked: boolean; now: Date; signal?: AbortSignal }): Promise<StoreCatalogItem[]>;
    /** How often the worker reads it (src/lib/store/pace.ts). Left out: at every store job, every 15 minutes. */
    pace?: StorePace;
    /** For a source that takes an order's pieces out of its count before the portal lets go of them (QuickBooks): how its counts and the portal's holds fit together. Left out: `stock` as given. */
    counts?: StoreCounts;
    /**
     * Set when a size's `stock` is the source's own count, which moves only with an order the source hears of (Square).
     * It never hears of an order a discount code left nothing to pay on, so such an order of a counted size is refused.
     * Left out: the count is the portal's to move (Stripe keeps none).
     */
    keepsCount?: true;
    /**
     * The items the store took from the source one at a time since `at` (Change in QuickBooks), as the source answered:
     * their words and price stand over those of a read asked for before then, which may be the old ones, and one with a
     * price isn't gone for being missing from that read. One retired there since stays gone, whatever that read says.
     */
    changedSince?(tx: Tx, scope: string, at: string): Promise<Map<string, StoreChangedItem>>;
    /** What part of the last read didn't work, in words for the staff member who pressed for it; null when all of it did. */
    problem?(): Promise<string | null>;
    /** Whether a host is the source's own for item photos: the core fetches a `photoUrl` from no other. Left out, it fetches none. */
    ownsPhotoHost?(host: string): Promise<boolean>;
    manageUrl: string;
    /**
     * The store adds its own to the source's items (the store spec's section 9.3, QuickBooks'): a photo kept in the
     * portal, sizes kept in the portal on one item (`own_sizes`), sizes grouped from the source's items (Group as
     * sizes), and a stock count for each size the source doesn't count.
     */
    portalAdditions?: boolean;
    /**
     * The books' product each of these portal items is tied to, in this `scope` (QuickBooks: the company), for the move
     * of the portal's store into the books (src/lib/store/books-move.ts). Only books the store moves into have it.
     */
    portalLinks?(tx: Tx, scope: string, itemIds: readonly string[]): Promise<Map<string, StorePortalLink>>;
    /** The same for these items now, in the list last kept, with the company and whether it lists anything to sell: null until its whole list has been read. */
    portalPreview?(itemIds: readonly string[]): Promise<{ scope: string; links: Map<string, StorePortalLink>; sells: boolean } | null>;
    /**
     * Whether the store may move into these books now, held so until the transaction ends (QuickBooks: connected to this
     * company, needing no Admin, with no change of company asked for). Asked after `pace.still()`, before the store's locks.
     */
    moveReady?(tx: Tx, scope: string): Promise<boolean>;
  };
  /**
   * What the source says of its items for Store items' table, by the source's ids (section 9.3): each one's category and
   * sales tax. Read from what the source last gave, never asked of it while the page draws.
   */
  "store.itemFacts": (sourceIds: readonly string[]) => Promise<Map<string, StoreItemFacts>>;
  /**
   * Making a new item at the source from Store items (section 9.4, QuickBooks'): the Drawer and its form, a server
   * component the core draws in the page's head (`from` null), and beside each item from before it is to replace
   * (`from` that item). `e` is what the person may do, for what it offers them. Its press is the plugin's own action,
   * which checks everything again.
   */
  "store.createItem": {
    drawer(o: { from: { id: string; name: string; priceCents: number; description: string } | null; e: Effective }): Promise<ReactNode>;
    /** The items asked for and not yet at the source, or stuck on the way, drawn on Store items; nothing when there are none. */
    open(o: { e: Effective }): Promise<ReactNode>;
  };
  /**
   * Changing an item at the source from its row on Store items (2026-12-22-quickbooks-item-changes-design.md,
   * QuickBooks'): for each of these store items, by its id, what its row's menu opens (the entry's words, and the Drawer
   * at its address, drawn with no button of its own and giving the focus back to `menuId`'s) unless every change of it is
   * already asked for, and `state`, where a change of it stands, a column of its own; none for an item that can't be
   * changed there. Asked once for the whole list. Its press is the plugin's own action.
   */
  "store.changeItem": (o: { itemIds: readonly string[]; e: Effective; menuId: (itemId: string) => string }) => Promise<Map<string, StoreItemChange>>;
  /**
   * Making items inactive at the source from Store items, and bringing them back (the same spec's slice I2,
   * QuickBooks'). `press`: Retire, one of the table's bulk actions, for the items listed. `list`: the items retired from
   * the portal (`store_item.retired_at`) whose names hold `q`, with Bring back; it draws its own words when there are
   * none. Their presses are the plugin's own actions.
   */
  "store.retireItems": {
    press(o: { items: readonly { id: string; name: string }[] }): Promise<ReactNode>;
    list(o: { q: string }): Promise<ReactNode>;
  };
  /**
   * Paying for one order (the store spec, section 4): a payment page for the whole order, made at the source, or a
   * refusal in words. Asked after the core's own transaction has made the order and held its stock, so nothing is held
   * across the outside call. The payment page is the source's: no card ever reaches the portal.
   */
  "store.checkout": {
    begin(order: StoreCheckoutOrder): Promise<StoreCheckoutAnswer>;
    /**
     * For an accounting plugin that is the club's store (QuickBooks, the store spec's section 9): whether this family
     * can pay online for these items, given the session's family and the items of its bag. False: the family pays at
     * the booster table (a family with no link to the books, or an item no longer sold there). Left out: every family can.
     */
    offers?(ask: { familyId: AppFamilyId; itemIds: readonly string[] }, tx?: Tx): Promise<boolean>;
    /**
     * Whether the payment page may add sales tax to the order's total (docs/superpowers/specs/2026-12-22-store-sales-tax-design.md),
     * asked for the words on the bag and a waiting order alone: "Total before tax". Left out: it adds none, or the
     * page's own words stand (QuickBooks). Asks the source nothing: a parent's page calls it.
     */
    mayAddTax?(): Promise<boolean>;
    /**
     * Whether it works out an order's sales tax by the address it is handed (Stripe, only while the club's Stripe Tax is
     * on). True: `begin()` is given a shipped order's address (`shipTo`), and must see that the tax goes by it or refuse.
     * Left out or false: it is never told an address. Asks the source nothing.
     */
    taxesByAddress?(): Promise<boolean>;
    /**
     * Whether it can charge an order that a discount code makes cheaper (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md,
     * section 6). Left out: it can't, so a store paid through it takes no codes. One that says so takes `discount` off what
     * it makes, checks there that what came off is the order's, and never lets the order be paid for another total than its own.
     */
    takesCodes?: true;
    /**
     * With `takesCodes`: whether it takes them now, where the source may say no (QuickBooks, whose company may not
     * allow discounts). `unknown`: the source hasn't been asked. Only `yes` lets a family use one. Left out: always
     * `yes`. Asks the source nothing: a parent's page calls it.
     */
    codesNow?(tx?: Tx): Promise<"yes" | "off" | "unknown">;
    /**
     * Whether it can charge an order's shipping (docs/superpowers/specs/2026-12-22-store-shipping-design.md, section 6).
     * Left out: it can't, so a club paid through it is offered no shipping. Square, Stripe and QuickBooks say so. One that
     * says so checks, in `begin()`, that the shipping on what the source
     * made is the portal's, and closes the page when it isn't: added sales tax can hide a missing amount from the check of
     * what was paid.
     */
    ships?: true;
    /**
     * Whether it can charge for shipping just now, for one that `ships` but needs something chosen first (QuickBooks: the
     * product shipping is billed as, still in its list). Left out: always. Asks the source nothing: a parent's page calls it.
     */
    shipsNow?(tx?: Tx): Promise<boolean>;
    /** One sentence or two an Admin should know before shipping through it, drawn on Store settings' Shipping card. Left out: none. */
    shipsNote?: string;
  };
  /**
   * Where orders stand at the source (the store spec, section 4), by its own ids: each id it knows, with its state.
   * `cancel`: closes an unpaid order's payment page so it can no longer be paid, answering true only when it is sure
   * of that; the core closes a waiting order unpaid only after it does.
   */
  "store.orders": {
    states(providerRefs: readonly string[]): Promise<Map<string, StoreOrderStanding>>;
    cancel(providerRef: string): Promise<boolean>;
    /** How long an order waits for payment before the core asks `cancel` (QuickBooks' invoice: 7 days). Left out: a day. */
    waitingMs?: number;
    /**
     * Tidies away what `begin` made at the source for one order's discount, by the order's reference (Stripe's coupon).
     * Asked once, after an order with a code is saved as paid, expired or cancelled. It may fail, and changes nothing here.
     */
    discountOver?(reference: string): Promise<void>;
    /**
     * Whether what this waiting order would be paid on came out wrong, so its family must not pay it (QuickBooks: an
     * order's invoice being voided, or the treasurer's). Given the order's own id, one of the session family's; it asks the
     * source nothing: the order's page calls it, and says so in place of its Pay button. Left out: never.
     */
    wrong?(orderId: string): Promise<boolean>;
  };
  /**
   * Waiting orders that can never close by themselves, for Store orders (QuickBooks: nothing there is left to pay or
   * void). Given the waiting orders on the page, it answers for each such order, by its id, what Cancel this order asks
   * first and does, an entry of its row's menu for staff with Store.Orders.ReadWrite alone. `act` is the plugin's own
   * action, which checks everything again.
   */
  "store.stuckOrders": (orders: readonly { id: string; familyName: string }[]) => Promise<Map<string, { consequence: string; act: () => Promise<{ ok: true; message: string } | { ok: false; errors: string[] }> }>>;
  /**
   * The product of the books each item of the portal's own store sells to (slice P3: QuickBooks'), drawn as one more
   * field of Add an item and Change this item while the accounting plugin that fills it pays for the store. `save` runs
   * inside the item's save, in its transaction, and answers what changed for its audit row, or a refusal in words.
   */
  "store.itemProducts": {
    label: string;
    hint: string;
    choices(): Promise<StoreItemProduct[]>;
    chosen(itemIds: readonly string[], tx?: Tx): Promise<Map<string, StoreItemProduct>>;
    save(tx: Tx, itemId: string, value: string | null): Promise<{ ok: true; before: string | null; after: string | null } | { ok: false; error: string }>;
  };
  /**
   * The product of the books shipping is billed as (the shipping spec, slice H4: QuickBooks'), drawn as one more field of
   * Store settings' Shipping card while the accounting plugin that fills it pays for the store, and needed before Ship
   * orders is turned on. The core keeps the choice in `store.shipping`. `choices` offers only what an invoice line may be;
   * `chosen` names the one kept, `active` false once it can't be billed any more, null for one of another company's;
   * `check` looks a choice from the page up again and answers it as the core keeps it, or a refusal in words. `empty` is
   * said when there is nothing to choose. `note`: what staff should know of where a shipping address goes, or null.
   */
  "store.shippingProduct": {
    label: string;
    hint: string;
    empty: string;
    choices(): Promise<StoreItemProduct[]>;
    chosen(product: ShippingProduct, tx?: Tx): Promise<StoreItemProduct | null>;
    check(value: string, tx: Tx): Promise<{ ok: true; product: ShippingProduct; name: string } | { ok: false; error: string }>;
    note(): Promise<string | null>;
  };
  /**
   * The source's notice that orders changed (the store spec, section 5), served by the core's one route,
   * /api/store/webhook/[key]: `verify` checks the source's signature on the raw body first and answers the source's ids
   * of the orders to read again, or null for a notice it can't trust. The core then reads each one back (`store.orders`)
   * before it changes a row: nothing in the notice itself is believed.
   */
  "store.webhook": {
    verify(body: string, headers: Headers): Promise<string[] | null>;
  };
  /**
   * Families pay their dues on this service's own page (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md,
   * section 4): `begin` makes one page for the whole payment, or refuses in words. Key the request on the reference, so a
   * retry makes no second page. Only a plugin that fills this and `dues.payments` can be chosen for dues (`dues.service`).
   */
  "dues.checkout": { begin(payment: DuesCheckout): Promise<DuesCheckoutAnswer> };
  /**
   * Where dues payments stand, asked of the service again by its own ids: it answers only for payments the portal made
   * on the account connected now, and leaves out any other. `cancel` is true only when the payment can no longer be paid
   * and nothing is paid or on its way: the core closes it on that word.
   */
  "dues.payments": { states(refs: readonly string[]): Promise<Map<string, DuesPaymentStanding>>; cancel(ref: string): Promise<boolean> };
  /**
   * Connecting the source (the store spec, section 3): whether it is connected, with the account's name as the source
   * gives it (text only), and the step drawn under the choice on Store settings, and on Integrations when families pay
   * their dues on it (Connect, or the connection with Disconnect). A server component, given only whether the person may
   * change it. `status` is asked for a parent's page too (`duesTakenOn()`), and inside a start's transaction, so it reads
   * only the portal's own tables, on `tx` when it is given one.
   */
  "store.connect": {
    status(tx?: Tx): Promise<{ connected: boolean; account: string | null }>;
    step(o: { canChange: boolean }): Promise<ReactNode>;
  };
  /** The signing service that is on (the signing spec, section 5). Parent code: what it answers a guardian's page is that guardian's alone. */
  "signing.service": SigningService;
  /**
   * What it holds through Boosters Rocket Connect, the portal's one registration with the relay, which the core keeps
   * (src/lib/connect/registration.ts): tokens or an account issued through the relay are known there by this portal's
   * id and key, and a connect through it in progress is redeemed under them, so while either stands neither the key nor
   * the id may change. Read from every installed plugin that fills it, on or not. `held(tx)` locks the plugin's own
   * connection row in the registration's transaction (after qbo_relay, in the order its own connect takes them), so a
   * connect storing its tokens at the same moment waits for the change, or the change for it.
   */
  "connect.holds": ConnectHolds;
};

/** One service's hold on the registration: tokens through the relay (`connected`), or a connect through it in progress. */
export type ConnectHeld = "connected" | { connectingMinutes: number } | null;
export type ConnectHolds = {
  /** The service's name in a sentence ("QuickBooks"), and the page where it is disconnected. */
  name: string;
  settings: { href: string; label: string };
  /** Where it is connected, as a button's words ("Connect QuickBooks"), offered once the registration is ready. */
  connect: { href: string; label: string };
  /** What disconnecting it there ends beyond this portal, in one sentence, where that applies (QuickBooks' shared grant). */
  disconnectNote?: string;
  held(tx?: Tx): Promise<ConnectHeld>;
  /** Whether it is connected at all, whichever way: the Connect page offers no Connect button for one that is. */
  connected(): Promise<boolean>;
};

/**
 * One manifest per plugin, in src/plugins/<key>/plugin.ts, and one line in INSTALLED (./index.ts). AGENTS.md's "New
 * plugin" checklist says what each part needs.
 */
export type Plugin = {
  key: string;
  kind: PluginKind;
  /** The name a person reads: "QuickBooks Online". */
  name: string;
  /** Accounting only. */
  nouns?: BooksNouns;
  /** Accounting only. */
  abilities?: readonly AccountingAbility[];
  /** Accounting only: how setup, Integrations and Settings list it among the accounting systems a club may choose. */
  offer?: AccountingOffer;
  /** Signing only: how Integrations and Settings list it among the signing services a club may choose. */
  signing?: SigningOffer;
  /** Kind "integration" only: how Integrations and Settings list it. */
  integration?: IntegrationOffer;
  permissions: readonly PluginPermission[];
  /** Action -> words, as ACTION_NAMES (src/lib/audit/actions.ts) holds them. */
  auditActions: Readonly<Record<string, string>>;
  /** The tables it owns. A core table never has a foreign key into one of them. */
  tables: readonly string[];
  /** Its item in SETTINGS_ITEMS (src/app/staff/(app)/settings/sections.ts), by key: a row of the Integrations page. Null for a plugin that brings no page yet. */
  settings: string | null;
  pages: readonly PluginPage[];
  jobs: readonly PluginJob[];
  /**
   * One wake's share of its jobs (slice P3), in their order: the worker calls it after the core's own jobs, only while
   * the plugin is on, and nothing of it runs while it is off. Each job guards itself, as the core's do.
   */
  runJobs(now: Date): Promise<JobRan[]>;
  /** Its lines on the Health page (slice P3), after the core's clean-up line, only while it is on. */
  health(now: Date): Promise<HealthLine[]>;
  slots: Partial<Slots>;
  /** Turning it off (slice P9): accounting only. The core's turn-off (src/lib/settings/turn-off.ts) calls these. */
  on?: TurnOff;
};

/** Something half done that keeps an accounting system from being turned off, in words, with where to settle it. */
export type TurnOffBlocker = { key: string; words: string; fix: { href: string; label: string } };

/** A payment the books last showed as paid, for the carry-over: the amount from the figures (null when it has no one amount) and when they were read. */
export type PaidAsRead = { requirementId: string; subjectId: SubjectId; cents: number | null; readAt: Date };

/** What a plugin's turn-off asks of the person: through Boosters Rocket, the acknowledgement Disconnect asks for, and the app the page was drawn for. */
export type TurnOffAsk = { acknowledged: boolean; drawnFor: string | null };

/**
 * An accounting plugin's part in being turned off (section 5). `canTurnOff`: what is half done now (none: it may go).
 * `paidAsLastRead`: each payment the books showed as paid, as last read, for these requirements, with no call to the
 * books. `turnOff`: in the core's transaction, the plugin's own disconnect, keeping its links and figures; `after` is
 * what must wait until that transaction has committed (an outside call), and `company` what the audit row names.
 */
export type TurnOff = {
  canTurnOff(tx?: Tx): Promise<TurnOffBlocker[]>;
  paidAsLastRead(requirements: readonly RequirementFields[]): Promise<PaidAsRead[]>;
  turnOff(tx: Tx, ask: TurnOffAsk, o: { actor: { door: "staff"; id: string; label: string }; ip: string | null; permission: string }):
    Promise<{ ok: true; company: Record<string, unknown> | null; after: () => Promise<void> } | { ok: false; errors: string[] }>;
};
