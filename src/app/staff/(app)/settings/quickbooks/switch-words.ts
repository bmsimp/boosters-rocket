// The words of a change of company (stage 4's slice M8), each in one constant, so the owner's change to any of them is
// one edit: the switch page's lists, its checkbox and press, the refusal on the setup page, the Disconnect warning and
// the line that sends staff to Accounting links. US English, in PRODUCT.md's voice.

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const SWITCH_PAGE = "/staff/settings/quickbooks/switch";
export const LINKS_PAGE = "/staff/links";

export type SwitchCounts = {
  links: { families: number; students: number; guardians: number };
  waitingRequests: number; unpaidBuyouts: number; paidBuyouts: number; madeBills: number;
  kept: { families: number; students: number; guardians: number };
};

/** Step 2's and the switch page's words for a choice of QuickBooks missing or not one of the two. */
export const CHOOSE_QUICKBOOKS = "Choose which QuickBooks to connect: the club's real books or an Intuit sandbox (test) company.";

export const SWITCH_WORDS = {
  title: "Connect a different QuickBooks company",
  lede: "This moves the portal to another QuickBooks company, for example from a sandbox trial to the club's real books. "
    + "The families, students and guardians stay just as they are. What belonged to the earlier company's books ends, and each family is linked to the new company's customers again.",
  endsTitle: "What a switch ends",
  ends: (c: SwitchCounts): string[] => [
    `Every link between the portal's records and the earlier company's customers: ${plural(c.links.families, "family link", "family links")}, ${plural(c.links.students, "student link", "student links")} and ${plural(c.links.guardians, "guardian link", "guardian links")}. You link them again on Accounting links.`,
    "What each family owes, as the portal last read it. Families see that their balance isn't available until they are linked and the new company is read.",
    `${plural(c.waitingRequests, "request", "requests")} still waiting to be sent to the earlier company. ${c.waitingRequests === 1 ? "It is" : "They are"} given up, and nothing more is sent there.`,
    `${plural(c.unpaidBuyouts, "unpaid volunteer buy-out", "unpaid volunteer buy-outs")}. Each one ends, and any that may leave something to settle is listed for the treasurer on Reconciliation; any invoice made for one stays in the earlier company's books, to settle there.`,
    ...(c.madeBills > 0 ? [`${plural(c.madeBills, "bill", "bills")} the portal made for payments. Each invoice stays in the earlier company's books, to settle there.`] : []),
    "The product or service chosen for each payment and buy-out requirement. You choose each one again from the new company's list on the requirement's page in Seasons; until then, a payment requirement has no invoice to show and families can't choose to pay instead of volunteering.",
    "The membership shape. You choose it again for the new company in step 3.",
  ],
  keptTitle: "What is kept",
  kept: (c: SwitchCounts): string[] => [
    `Every family, student and guardian: ${plural(c.kept.families, "family", "families")}, ${plural(c.kept.students, "student", "students")} and ${plural(c.kept.guardians, "guardian row", "guardian rows")}.`,
    "Every sign-in, session and welcome: parents keep signing in as they do now.",
    "The seasons' ticks, waivers and chosen lists, and all volunteering: sign-ups, check-ins and credit.",
    "Every signed form, still downloadable by its family and by staff.",
    `${plural(c.paidBuyouts, "paid volunteer buy-out", "paid volunteer buy-outs")}, which keep counting.`,
  ],
  backupTitle: "Before you start",
  backup: "Take a backup first: on the server, in ~/booster-rocket/deploy, run docker compose run --rm backup --now.",
  disconnectFirst: "QuickBooks is connected now. Disconnect it first, from QuickBooks settings, then come back here.",
  /** Bills still on their way: the switch waits for them. */
  billsUnderWay: "Bills are still being made in QuickBooks, so the company can't be changed yet. Wait for them to finish, or give them up on Reconciliation, then come back here.",
  confirm: "I understand that every family's link to the books ends, and that each family is linked to the new company again on Accounting links.",
  press: "Switch companies: sign in to Intuit",
  notConfirmed: "Check the box to say you understand what a switch ends, then try again.",
  /** Through Boosters Rocket, a choice of QuickBooks missing or not one of the two (the words step 2 uses). */
  chooseEnvironment: CHOOSE_QUICKBOOKS,
  /** With the club's own Intuit app: the QuickBooks its keys are for, which only new keys in step 1 change. */
  ownAppEnvironment: (e: "production" | "sandbox" | null) => e === null
    ? "The club's Intuit app has no keys saved yet. Save them in step 1 first."
    : `The club's Intuit app is set to ${e === "production" ? "production, the club's real books" : "sandbox, Intuit's test companies"}. To connect the other, save the app's ${e === "production" ? "Development" : "Production"} keys in step 1.`,
  ownAppLink: "Step 1: How to connect",
  setupLink: "Connect a different company",
  setupHint: "Moving the portal to another QuickBooks company ends every family's link to the books.",
} as const;

const BOOKS = { production: "the club's real books", sandbox: "a sandbox company" } as const;

/** Step 2's question while nothing is connected and the roster names a company (the owner's finding of 2026-11-25). */
export const STEP2_WORDS = {
  legend: "Which company",
  /** The name is QuickBooks text: it goes into a text node only. */
  same: (name: string | null) => (name ? `The same company as before (${name})` : "The same company as before"),
  sameHint: "Reconnects the company the families were read from. Nothing is cleared.",
  different: "A different company",
  differentHint: "Moves the portal to another QuickBooks company. Read what that ends and keeps before you press.",
  /** Why "the same company" can't be chosen: the QuickBooks being connected isn't the one the families came from. */
  forced: (roster: "production" | "sandbox", connecting: "production" | "sandbox", relay: boolean) => relay
    ? `The families came from ${BOOKS[roster]}, so ${connecting === "production" ? "the club's real books are" : "a sandbox company is"} a different company.`
    : `The families came from ${BOOKS[roster]}, and the club's Intuit app is set to ${connecting === "production" ? "the real books" : "a sandbox company"}, so this is a different company.`,
  unknown: "The portal doesn't know whether the families came from the club's real books or a sandbox company, so both choices are open. Choose the one you mean.",
  /** Refusals of step 2's press. */
  chooseCompany: "Choose whether this is the same QuickBooks company as before or a different one, then press Connect to QuickBooks again.",
  environmentDiffers: "The families came from the other QuickBooks, so that is a different company. Choose A different company to move the portal to it, or choose the QuickBooks the families came from.",
} as const;

/** The setup page's words for a different company refused with no ask (`roster_company`). */
export const ROSTER_COMPANY_REFUSED = "That is a different QuickBooks company from the one the portal's families were read from, so nothing was connected and nothing was changed. "
  + "To reconnect the club's company, start again and choose it in Intuit. To move the portal to this other company, choose A different company in step 2 first: it lists what a switch ends and keeps.";

/** The settings view's warning beside Disconnect, while people can sign in. */
export const disconnectWarning = (people: number) =>
  `${plural(people, "person", "people")} can sign in to the portal now. Reconnecting this same QuickBooks company after a disconnect keeps everything as it is for them. `
  + "Connecting a different company ends every family's link to the books, until each is linked again.";

/** Said, to someone who may link families, while the roster's company has active families with no link. */
export const relinkLine = (families: number) =>
  `${plural(families, "family has", "families have")} no link to this QuickBooks company's customers yet. Link ${families === 1 ? "it" : "them"} on Accounting links, so ${families === 1 ? "its" : "their"} balance can be shown.`;
