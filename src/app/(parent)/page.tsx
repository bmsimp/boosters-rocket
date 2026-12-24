import { requireParentPage } from "@/lib/guards";
import { loadMyFamily } from "@/lib/parents/my-family";
import { canChangeMyEmail } from "@/lib/parents/email-change";
import { firstName } from "@/lib/parents/first-name";
import { clubToday, getClubSettings } from "@/lib/settings/club";
import { loadMySeason } from "@/lib/seasons/my-season";
import { Fragment } from "react";
import { DetailsBox, NotSetUpBox } from "./family-boxes";
import { accountingOn } from "@/plugins";
import { HomeStudents, HomeToDo } from "./home-parts";
import { SeasonRuler, currentStep } from "./season-parts";
import { passkeyOfferFor } from "@/lib/parents/passkey-offer";
import { PasskeyOffer } from "./passkey-offer";
import { NO_OFFER, notificationOfferFor } from "@/lib/push/offer";
import { NotificationOffer } from "./notification-offer";
import { PageHeader } from "../components/ui/page-header";
import { myMessagesSummary } from "@/lib/messages/parent";
import { HomeMessages } from "./messages/message-parts";
import { paymentTracking } from "@/lib/settings/payments";
import { duesToPay } from "@/lib/dues/my-dues";
import { myCalendar } from "@/lib/calendar/my-calendar";
import { daysAfter } from "@/lib/volunteer/clock";
import { clockIn, comingUp } from "./calendar/items";
import { HomeComingUp } from "./calendar/coming-up";
import { myHealthRows } from "@/lib/student-health/my-health";
import { storeWhere } from "@/lib/store/where";
import { HomeStoreCard } from "./store/home-card";
import { myClubFiles, newestOf } from "@/lib/files/club-parent";
import { HomeClubFiles } from "./files/file-parts";

export const metadata = { title: "Home" };

/**
 * Home. The season ruler for the club's current season, then the family's name with one quiet line (the season's step
 * and, while the club keeps its books in the portal, when the money figures are from), then, in the order a phone shows
 * them: To do (the open invoices with their Pay, and what the current step still asks), Coming up (the family's next three dates and the way to Calendar), the students with where each
 * stands, the club's files (their newest, and the way to them; nothing with none), the total owed once, and the parent's own details. The money is the accounting plugin's, its slot
 * `parent.homeCards` (stage 5's slice P4): with none on there is no money box, no invoice and no "as of" line. At 760px and wider the styles for `.home` put the lists on the left and the total and details
 * on the right. A family the portal may not show gets the greeting and the not-set-up box alone.
 *
 * Home is where everyone lands after signing in, so its guard carries no return address. That is why the passkey offer
 * (the sign-in release, slice SI-8) is here, after the heading and before the lists: drawn only in a session made in
 * the last 10 minutes by a sign-in that proved the password and a second step, to a person who may add a passkey with
 * one tap and holds none, at most once a month on a device and not after their third "Not now" (passkeyOfferFor(),
 * src/lib/parents/passkey-offer.ts). It is given only APP_URL's origin. Then the club's messages (club messages, spec
 * section 5): a card while this parent has new ones, a quiet line once all are read, nothing when there are none, and
 * nothing beside the not-set-up box, which stands alone. Right below To do, never above it, the offer of notifications on
 * this device (issue #244; notificationOfferFor(), src/lib/push/offer.ts), only on a load that offers no passkey: Home
 * asks one thing at a time. It is mounted with no offer too, so its answer outlives the redraw the answer causes.
 */
export default async function ParentHome() {
  const ctx = await requireParentPage();
  const [family, club, ownEmail, offer] = await Promise.all([loadMyFamily(ctx), getClubSettings(), canChangeMyEmail(ctx), passkeyOfferFor(ctx)]);
  // The family's money first, from the accounting plugin that is on, handed the session's family alone: a read that
  // brings stale figures up to date is made before the season's payment lines are worked out from the same row, so the
  // money and those lines never disagree on one page.
  const cards = family ? (await accountingOn())?.slots["parent.homeCards"] : undefined;
  const money = cards ? await cards(ctx.familyId) : null;
  // The club's current season as it stands for this family: only for a family the portal may show, and null when no
  // season is current. With none there is no ruler, and nothing in its place.
  const season = family ? await loadMySeason(ctx) : null;
  const step = currentStep(season);
  const messages = family ? await myMessagesSummary(ctx.parentId) : null;
  // What's coming up on the family's calendar (the calendar spec's section 4): its next three items in the Agenda's eight weeks.
  const today = await clubToday();
  // The club store's card, while the club has a store (the store spec, the owner's answer 3).
  const storeOpen = family ? (await storeWhere()).kind !== "none" : false;
  // Which students still have no health details, while the club keeps them: never what any hold.
  const health = family ? ((await myHealthRows(ctx.familyId)) ?? []).filter((r) => r.checkedOn === null) : [];
  const newestFile = family ? newestOf((await myClubFiles(ctx.familyId)) ?? []) : null;
  const coming = family ? comingUp(await myCalendar({ familyId: ctx.familyId, parentId: ctx.parentId }, today, daysAfter(today, 7 * 8 - 1)), today, clockIn(club.timeZone)) : [];
  if (!family) {
    const first = firstName(ctx.name);
    return (
      <main className="wrap home">
        <PageHeader className="home-head" title={first ? `Hi, ${first}` : "Hi"} />
        {offer.offered && <PasskeyOffer portalOrigin={offer.portalOrigin} />}
        {/* When the portal may not show the family, nothing of it is shown, money included. */}
        <NotSetUpBox treasurerEmail={club.treasurerEmail} />
      </main>
    );
  }
  const notifications = offer.offered ? NO_OFFER : await notificationOfferFor(ctx);
  const meta = [
    season && (step ? `${season.name} · ${step.name}` : season.name),
    money?.lede,
  ].filter(Boolean);
  return (
    <>
      {season && <SeasonRuler season={season} />}
      <main className="wrap home">
        <PageHeader className="home-head" title={family.name}
          lede={meta.length > 0 ? meta.map((m, i) => <Fragment key={i}>{i > 0 && <span aria-hidden="true"> · </span>}{m}</Fragment>) : undefined} />
        {offer.offered && <PasskeyOffer portalOrigin={offer.portalOrigin} />}
        {messages && <HomeMessages summary={messages} />}
        <div className="home-lists">
          <HomeToDo money={money} season={season} students={family.students} health={health} paymentsByHand={(await paymentTracking()).kind === "byHand"} dues={await duesToPay(ctx.familyId)} />
          <NotificationOffer publicKey={notifications.publicKey} volunteering={notifications.volunteering} everythingEmailed={notifications.everythingEmailed} />
          {storeOpen && <HomeStoreCard familyId={ctx.familyId} />}
          <HomeComingUp items={coming} today={today} />
          <HomeStudents students={family.students} season={season} />
          {newestFile && <HomeClubFiles newest={newestFile} />}
        </div>
        <div className="home-side">
          {money?.side}
          <DetailsBox who={family.me} treasurerEmail={club.treasurerEmail} ownEmail={ownEmail && "family"} />
        </div>
      </main>
    </>
  );
}
