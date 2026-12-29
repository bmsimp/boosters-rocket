// The QuickBooks Online plugin's manifest (docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 3).
// Slice P1 declared what existed; slice P7 moved its code here, beside this file (connection/, money/, buyouts/,
// seasons/, sandbox-check/, switch/, links/, parent/, books/, writes/, families/). Plain data, and functions that load
// QuickBooks' code only when called: it imports none, so the core reading the plugin list (src/plugins/index.ts) pulls
// none in.
import { ACTION_NAMES } from "@/lib/audit/actions";
import { ACCOUNTING_ABILITIES, type Plugin } from "../types";
// A type only, gone at build: the manifest loads none of its code until a slot is asked.
import type { GuardianQueued as Queued } from "./writes/writes";

/** The audit actions QuickBooks brings: whole families of them by prefix, and a few of the roster's by name. */
const ACTION_PREFIXES = ["accounting.", "bill.", "money.", "quickbooks.", "roster.customer.", "roster.write.", "roster.writes.", "settings.quickbooks.", "volunteer.buyout.", "volunteer.buyouts."];
const ACTIONS = ["roster.refresh", "roster.refresh.failed", "roster.cleared", "roster.family.created_in_quickbooks", "roster.family.deactivate", "roster.record.follows",
  "roster.student.linked_after_giving_up", "roster.student.move", "settings.membership.save", "season.requirement.buyout"];
/** The registration with Boosters Rocket Connect's, the core's since it moved there (src/lib/connect/), under the names it had. */
const CORES = ["settings.quickbooks.relay.key_made", "settings.quickbooks.relay.portal_id"];
const ours = (action: string) => !CORES.includes(action) && (ACTIONS.includes(action) || ACTION_PREFIXES.some((p) => action.startsWith(p)));

export const quickbooks = {
  key: "quickbooks",
  kind: "accounting",
  name: "QuickBooks Online",
  nouns: { books: "QuickBooks", customer: "customer", customers: "customers" },
  // QuickBooks declares every optional ability: the customer create, rename, move (the change of parent) and make
  // inactive after the balance read, the phone and address update, the email field update, and the buy-out invoice's
  // create and void.
  abilities: ACCOUNTING_ABILITIES,
  offer: {
    // Drawn at Intuit's smallest allowed size, 26px, with half its height clear on every side (brand/README.md).
    logo: { src: "/integrations/quickbooks/qb-ball.svg", size: 26, roomy: true },
    setupHint: "Families see what they owe and pay online. The first Admin connects it after setup.",
    turnOnHint: "Shows each family its invoices with a Pay button. You connect it next.",
    does: "Reads families, students and invoices; sends the names and changes staff make on the roster.",
    href: "/staff/settings/quickbooks",
    connectHref: "/staff/settings/quickbooks/setup",
  },
  permissions: [
    { name: "Settings.QuickBooks.ReadWrite", adminOnly: true, own: true },
    { name: "Finance.Balance.Read", adminOnly: false, own: true },
    { name: "Finance.Invoices.ReadWrite", adminOnly: false, own: true },
    { name: "Accounting.Link.ReadWrite", adminOnly: false, own: true },
  ],
  auditActions: Object.fromEntries(Object.entries(ACTION_NAMES).filter(([action]) => ours(action))),
  tables: ["qbo_connection", "qbo_customer_type", "qbo_customer", "qbo_item", "family_money", "write_queue", "qbo_check_run", "qbo_check_record",
    "accounting_link", "accounting_link_ended", "buyout", "qbo_store_item", "qbo_store_invoice", "qbo_call_count", "qbo_bill", "qbo_bill_check"],
  settings: "quickbooks",
  pages: [
    { path: "/staff/settings/quickbooks", door: "staff", permission: "Settings.QuickBooks.ReadWrite" },
    { path: "/staff/settings/quickbooks/setup", door: "staff", permission: "Settings.QuickBooks.ReadWrite" },
    { path: "/staff/settings/quickbooks/check", door: "staff", permission: "Settings.QuickBooks.ReadWrite" },
    { path: "/staff/settings/quickbooks/switch", door: "staff", permission: "Settings.QuickBooks.ReadWrite" },
    { path: "/staff/balances", door: "staff", permission: "Finance.Balance.Read" },
    { path: "/staff/balances/[familyId]", door: "staff", permission: "Finance.Balance.Read" },
    { path: "/staff/reconciliation", door: "staff", permission: "Roster.Read" },
    { path: "/staff/bills/[requirementId]", door: "staff", permission: "Finance.Invoices.ReadWrite" },
    { path: "/staff/links", door: "staff", permission: "Accounting.Link.ReadWrite" },
    { path: "/staff/roster/[id]/buyouts", door: "staff", permission: "Roster.Read" },
    { path: "/payments", door: "parent", permission: null },
    { path: "/volunteer/pay-instead/[requirementId]/[choice]", door: "parent", permission: null },
  ],
  jobs: [
    { name: "quickbooks.token_refresh", due: "before the access token expires" },
    { name: "roster.refresh", due: "every few hours, and when staff or a take-in ask" },
    { name: "roster.write_queue", due: "every minute while a write waits" },
    { name: "money.read_all", due: "daily" },
    { name: "buyouts.check", due: "daily" },
    { name: "parents.contact_take_in", due: "once, after a roster read that keeps billing addresses" },
  ],
  // Today's jobs, in today's order (slice P3): the worker runs them after the core's, only while QuickBooks is on.
  runJobs: async (now) => (await import("@/plugins/quickbooks/worker-jobs")).runQuickBooksJobs(now),
  // Its lines on the Health page (slice P3): the connection, Boosters Rocket Connect, the read of every family's invoices,
  // the buy-out check and the estimate of the calls Intuit meters.
  health: async (now) => (await import("@/plugins/quickbooks/health-lines")).quickbooksHealthLines(now),
  // Turning it off (slice P9): refused while a change is on its way, a buy-out is half made or a change of company is
  // under way; the payments QuickBooks last showed as paid, for the carry-over; and Disconnect, keeping links and figures.
  on: {
    canTurnOff: async (tx) => (await import("@/plugins/quickbooks/turn-off")).canTurnOff(tx),
    paidAsLastRead: async (requirements) => (await import("@/plugins/quickbooks/turn-off")).paidAsLastRead(requirements),
    turnOff: async (tx, ask, o) => (await import("@/plugins/quickbooks/turn-off")).turnOff(tx, ask, o),
  },
  slots: {
    // What it holds through Boosters Rocket Connect, the core's registration: tokens through the relay, or a connect in progress.
    "connect.holds": {
      name: "QuickBooks", settings: { href: "/staff/settings/quickbooks", label: "QuickBooks settings" },
      connect: { href: "/staff/settings/quickbooks/setup", label: "Connect QuickBooks" },
      // Its Disconnect's acknowledgement (DISCONNECT_WORDS.relayWarning on QuickBooks settings), said where the key waits on it.
      disconnectNote: "Other portals connected to this QuickBooks company through Boosters Rocket may be disconnected too.",
      held: async (tx) => (await import("@/plugins/quickbooks/connection/connection")).relayHold(tx),
      connected: async () => (await (await import("@/plugins/quickbooks/connection/connection")).connectionView()).connected,
    },
    // Its status on Settings (slice P7): the connection, and its Health line.
    "settings.status": async (health) => (await import("@/plugins/quickbooks/settings-status")).quickbooksStatus(health),
    // Its pages in the staff menu, the hubs and the tab bar (slice P3), where they were: Accounting links in Families after
    // Groups (the page is the linking permission's and checks Roster.Read itself, so it is offered only with both), and
    // the Money group, which is all QuickBooks'.
    "staff.menu": [
      { group: "Families", href: "/staff/links", label: "Accounting links", about: "Which family is which customer in the books, and what differs between them.",
        needs: ["Accounting.Link.ReadWrite", "Roster.Read"], after: "/staff/groups" },
      { group: "Money", href: "/staff/balances", label: "Balances", about: "What each family owes, from the books.", needs: ["Finance.Balance.Read"] },
      { group: "Money", href: "/staff/reconciliation", label: "Reconciliation", about: "Changes waiting to reach the books, and what needs a look.", needs: ["Roster.Read"] },
    ],
    // The staff home (slice P3): the changes on their way to QuickBooks in Today, and "QuickBooks needs attention".
    "staff.homeLines": {
      today: async (e) => (await import("@/plugins/quickbooks/staff-home")).quickbooksToday(e),
      warnings: async (e) => (await import("@/plugins/quickbooks/staff-home")).quickbooksWarnings(e),
    },
    // Today's flow (stage 3's slices 9d and 9e): the portal's record first, then made in QuickBooks, for a family by a
    // staff member who may link families; a student made there under a linked family (the linked form), or kept in the
    // portal only in a family with no link (the portal's form), each refusing a family whose link changed since.
    "families.howToAdd": {
      family: async (ask, rosterTag, o) => (await import("@/plugins/quickbooks/writes/writes")).addFamily(ask, rosterTag, o),
      student: async (familyId, name, rosterTag, o) => {
        const writes = await import("@/plugins/quickbooks/writes/writes");
        return o.asLinked ? writes.addStudentToLinked(familyId, name, rosterTag, o) : writes.changeInPortal({ op: "add_student", familyId, name }, rosterTag, o);
      },
    },
    // The books' side of a saved guardian and of a person's details (slice P7): today's locks, tries and words. What
    // the core hands back is what its event handler queued (QUICKBOOKS_GUARDIAN_EVENTS), so it is read as that again.
    "records.sends": {
      guardianMaySend: async (rows, tx) => (await import("@/plugins/quickbooks/writes/writes")).guardianMaySend(rows, tx),
      whileGuardiansHeld: async (ids, send) => (await import("@/plugins/quickbooks/writes/writes")).whileGuardiansHeld(ids, send),
      guardianChangeWaiting: async (tx, ids) => (await import("@/plugins/quickbooks/writes/writes")).guardianChangeWaiting(tx, ids),
      familyCreateWaiting: async (tx, id) => (await import("@/plugins/quickbooks/writes/writes")).familyCreateWaiting(tx, id),
      familySendingFree: async (tx, id) => (await import("@/plugins/quickbooks/writes/writes")).familySendingFree(tx, id),
      sendGuardianSaved: async (queued, op, o) => (await import("@/plugins/quickbooks/writes/writes")).sendGuardianSaved(queued as Queued[], op, o),
      guardianSentWords: async (sent, op, who) => (await import("@/plugins/quickbooks/writes/writes")).guardianSentWords(sent as Queued[], op, who),
      linkImported: async (tx, l, o) => (await import("@/plugins/quickbooks/links/import-guardian")).linkImported(tx, l, o),
      guardianStandings: async (rows) => (await import("@/plugins/quickbooks/writes/writes")).guardianStandings(rows),
      keptContactsOf: async (ids) => (await import("@/plugins/quickbooks/writes/writes")).keptContactsOf(ids),
      familyPagesStand: async () => (await import("@/plugins/quickbooks/books/queries")).familyPagesStand(),
      contactSaved: async (of, ids, op, whose, o) => {
        const w = (await import("@/plugins/quickbooks/writes/writes"));
        return w.contactSavedWords(await w.sendContactSaved(of, ids, op), whose, o);
      },
    },
    // What its links say of the core's records (slice P7): the roster's company, each record's customer, the shape.
    "records.links": {
      rosterSource: async (tx) => (await import("@/plugins/quickbooks/books/source")).getRosterSource(tx),
      recordsCompany: async (tx) => (await import("@/plugins/quickbooks/links/links")).recordsCompany(tx),
      connectedToAnotherCompany: async (tx) => (await import("@/plugins/quickbooks/links/links")).connectedToAnotherCompany(tx),
      linksOf: async (records, tx) => (await import("@/plugins/quickbooks/links/links")).linksOf(records, tx),
      customerOfFamily: async (id, tx) => (await import("@/plugins/quickbooks/links/links")).customerOfFamily(id, tx),
      customerOfStudent: async (id, tx) => (await import("@/plugins/quickbooks/links/links")).customerOfStudent(id, tx),
      familyLinkState: async (id, tx) => (await import("@/plugins/quickbooks/links/links")).familyLinkState(id, tx),
      shape: async (tx) => (await import("@/plugins/quickbooks/books/shape")).getShape(tx),
    },
    // The Families pages with QuickBooks (slice P7): the list and a family's page, as they were.
    "staff.familyPages": {
      list: async (o) => (await import("@/plugins/quickbooks/families/families-page")).quickbooksFamiliesPage(o),
      family: async (o) => (await import("@/plugins/quickbooks/families/family-page")).quickbooksFamilyPage(o),
    },
    // The three pages accounting plugins share (the Xero spec, section 5), each guarded by the core's thin page: today's.
    "staff.balances": async (o) => (await import("@/plugins/quickbooks/families/balances-page")).quickbooksBalancesPage(o),
    "staff.links": async (o) => (await import("@/plugins/quickbooks/links/links-page")).quickbooksLinksPage(o),
    "parent.payments": async (ctx) => (await import("@/plugins/quickbooks/parent/payments-page")).quickbooksPaymentsPage(ctx),
    // The Families pages' own changes (slice P7): a record with no link changed in the portal only under the roster's
    // lock (changeInPortal()), and a student moved, sent to QuickBooks for a linked one (moveStudent()).
    "families.howToChange": {
      inPortal: async (ask, rosterTag, o) => (await import("@/plugins/quickbooks/writes/writes")).changeInPortal(ask, rosterTag, o),
      move: async (studentId, toFamilyId, rosterTag, o) => (await import("@/plugins/quickbooks/writes/writes")).moveStudent(studentId, toFamilyId, rosterTag, o),
    },
    // Today's queueing of what a save sends on (slice P6): the contact queue's and the roster write module's handlers.
    "records.events": {
      contact: async (tx, e, o) => (await import("@/plugins/quickbooks/parent/contact-queue")).QUICKBOOKS_DETAILS_EVENTS.contact(tx, e, o),
      email: async (tx, e, o) => (await import("@/plugins/quickbooks/parent/contact-queue")).QUICKBOOKS_DETAILS_EVENTS.email(tx, e, o),
      guardian: async (tx, e, o) => (await import("@/plugins/quickbooks/writes/writes")).QUICKBOOKS_GUARDIAN_EVENTS.guardian(tx, e, o),
    },
    // The payment kind (slice P5): met when invoices carrying the requirement's QuickBooks product or service exist for
    // the family or student and none of them is still open (src/plugins/quickbooks/money/payment-rule.ts), judged from the figures
    // QuickBooks last gave the family; "No invoice yet" while there are none.
    "seasons.paymentSource": {
      standings: async ({ requirements, asked, viewing }) => {
        const [{ paymentStandings }, { pairKey }] = await Promise.all([import("@/plugins/quickbooks/money/payment-standings"), import("@/lib/seasons/kinds")]);
        return new Map((await paymentStandings(requirements, asked, viewing.amounts)).map((s) => [pairKey(s.requirementId, s.subjectId), s.standing]));
      },
      nothingYet: async () => {
        const { NO_INVOICE_YET } = await import("@/plugins/quickbooks/money/payment-rule");
        return () => NO_INVOICE_YET;
      },
      // When each family's figures were last read: the due reminders never remind from figures too old to tell.
      figuresReadAt: async (familyIds) => new Map([...(await (await import("@/plugins/quickbooks/money/stored")).moneyRows(familyIds))].map(([id, row]) => [id, row.readAt])),
    },
    // A requirement's staff page (slice P7): the product or service a payment is met by, and the buy-out offer's price
    // and product, each read from the books' list.
    "seasons.requirementBoxes": {
      payment: async (ask) => (await import("@/plugins/quickbooks/seasons/paid-by-box")).paidByBox(ask),
      volunteer: async (ask) => (await import("@/plugins/quickbooks/seasons/buyout-box")).buyoutBox(ask),
    },
    // Waiving someone billed (the billing spec, section 7): the invoice stays theirs in QuickBooks, said before the press.
    "seasons.waiveNotes": async (requirementId) => (await import("@/plugins/quickbooks/bills/waive-notes")).waiveNotes(requirementId),
    // Volunteering's counts (slice P5): a live buy-out's words, and a paid one's credit, which counts while QuickBooks is off too.
    "volunteer.creditSources": {
      bought: async (requirementIds, asked, key, o) => (await import("@/plugins/quickbooks/buyouts/standing")).buyoutCredit(requirementIds, asked, key, o),
    },
    // The buy-out offer on a volunteer requirement (slice P5), for the session's family's Volunteer page.
    "volunteer.requirementOffers": {
      mine: async (ctx) => (await import("@/plugins/quickbooks/buyouts/my-buyouts")).myOffers(ctx),
    },
    // The parent's money (slice P4): the Payments tab after Calendar, Home's money box with its open invoices and its
    // "Payments as of" line, and today's words for saved details, which are sent on to the books.
    "parent.tabs": [{ href: "/payments", label: "Payments", after: "/calendar" }],
    "parent.homeCards": async (familyId) => (await import("@/app/(parent)/payments/home-cards")).quickBooksHomeCards(familyId),
    // The family's calendar (the calendar spec's slice C6): each of its own invoices on the day it is due, in words only,
    // from the figures last stored, asking QuickBooks nothing.
    "calendar.items": async (ask) => (await import("@/plugins/quickbooks/money/calendar-items")).invoiceDueDates(ask),
    // The club's store in QuickBooks (the store spec, section 9, slice Q1): its items are QuickBooks' own products and
    // services, read hourly while any is shown and daily otherwise, with a photo, sizes and stock the store adds; staff who
    // manage store items make new ones in QuickBooks, through the write queue. Each order is an invoice on the family's
    // own customer (slice P3), with its Pay online link; families with no link pay at the booster table. Its invoices
    // are read again every 15 minutes by the core's store job, and voided after 7 days unpaid.
    "store.catalog": {
      read: async (o) => (await import("@/plugins/quickbooks/store/catalog")).readStoreCatalog(o),
      // Intuit meters every read, for all the clubs on Boosters Rocket Connect together (the store spec, section 9.8).
      pace: { shownMs: 3_600_000, hiddenMs: 24 * 3_600_000, failedMaxMs: 6 * 3_600_000,
        scope: async () => (await import("@/plugins/quickbooks/store/catalog")).readableCompany(),
        still: async (tx, scope) => (await import("@/plugins/quickbooks/store/catalog")).stillCompany(tx, scope) },
      counts: {
        before: async () => (await import("@/plugins/quickbooks/store/counts")).countsBefore(),
        left: async (tx, before, answer) => (await import("@/plugins/quickbooks/store/counts")).countsLeft(tx, before, answer),
        fresh: async (ids) => (await import("@/plugins/quickbooks/store/counts")).freshCounts(ids),
      },
      changedSince: async (tx, scope, at) => (await import("@/plugins/quickbooks/store/catalog")).changedSince(tx, scope, at),
      problem: async () => (await import("@/plugins/quickbooks/store/catalog")).booksProblem(),
      manageUrl: "https://qbo.intuit.com/app/items",
      portalAdditions: true,
      portalLinks: async (tx, scope, ids) => (await import("@/plugins/quickbooks/store/products")).portalLinks(tx, scope, ids),
      portalPreview: async (ids) => (await import("@/plugins/quickbooks/store/products")).portalPreview(ids),
      moveReady: async (tx, scope) => (await import("@/plugins/quickbooks/store/catalog")).moveReady(tx, scope),
    },
    "store.itemFacts": async (ids) => (await import("@/plugins/quickbooks/store/catalog")).storeItemFacts(ids),
    "store.createItem": {
      drawer: async (o) => (await import("@/plugins/quickbooks/store/create-drawer")).CreateItemDrawer(o),
      open: async (o) => (await import("@/plugins/quickbooks/store/open-creates")).OpenItemCreates(o),
    },
    "store.changeItem": async (o) => (await import("@/plugins/quickbooks/store/change-drawer")).changePresses(o),
    "store.retireItems": {
      press: async (o) => (await import("@/plugins/quickbooks/store/retire-items")).RetirePress(o),
      list: async (o) => (await import("@/plugins/quickbooks/store/retire-items")).RetiredItems(o),
    },
    "store.checkout": {
      begin: async (order) => (await import("@/plugins/quickbooks/store/writes")).beginStoreCheckout(order),
      offers: async (ask, tx) => (await import("@/plugins/quickbooks/store/writes")).storeOffers(ask, tx),
      takesCodes: true,
      codesNow: async (tx) => (await import("@/plugins/quickbooks/store/discounts")).discountsNow(tx),
      ships: true,
      shipsNow: async (tx) => (await import("@/plugins/quickbooks/store/shipping")).shipsNow(tx),
    },
    // The last line of a shipped order's invoice (the shipping spec, slice H4).
    "store.shippingProduct": {
      label: "QuickBooks product",
      hint: "Shipping is billed as this product. Its sales tax setting in QuickBooks applies.",
      empty: "QuickBooks has no product shipping can be billed as. Add a service there, then read items from QuickBooks on Store items.",
      choices: async () => (await import("@/plugins/quickbooks/store/shipping-product")).shippingChoices(),
      chosen: async (product, tx) => (await import("@/plugins/quickbooks/store/shipping-product")).shippingChosen(product, tx),
      check: async (value, tx) => (await import("@/plugins/quickbooks/store/shipping-product")).checkShippingProduct(value, tx),
      note: async () => (await import("@/plugins/quickbooks/store/shipping-product")).shippingNote(),
    },
    "store.orders": {
      states: async (refs) => (await import("@/plugins/quickbooks/store/writes")).storeInvoiceStates(refs),
      cancel: async (ref) => (await import("@/plugins/quickbooks/store/writes")).cancelStoreInvoice(ref),
      waitingMs: 7 * 86_400_000,
      wrong: async (orderId) => (await import("@/plugins/quickbooks/store/total")).invoiceIsWrong(orderId),
    },
    "store.stuckOrders": async (orders) => (await import("@/plugins/quickbooks/store/close-press")).stuckOrderPresses(orders),
    // Until the portal's own store has moved into QuickBooks (section 9.5), each of its items sells to a product, as before.
    "store.itemProducts": {
      label: "QuickBooks product",
      hint: "Where this item's sales go in your books. Families pay for an item with none at the booster table.",
      choices: async () => (await import("@/plugins/quickbooks/store/products")).productChoices(),
      chosen: async (ids, tx) => (await import("@/plugins/quickbooks/store/products")).chosenProducts(ids, tx),
      save: async (tx, itemId, value) => (await import("@/plugins/quickbooks/store/products")).saveProduct(tx, itemId, value),
    },
    "parent.contactSaved": async (_familyId, whose) => {
      const { CONTACT_COPY } = await import("@/lib/parents/contact-edits");
      return whose === "family" ? CONTACT_COPY.savedFamily : CONTACT_COPY.saved;
    },
  },
} as const satisfies Plugin;
