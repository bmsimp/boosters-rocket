import { Drawer, Notice } from "../../components/ui";
import { makeCalendarLinkAction, removeCalendarLinkAction } from "./actions";
import { FeedBody } from "./link-parts";

/** The addresses each calendar service subscribes from: each carries the link to that service, which is what subscribing is. */
export function subscribeAddresses(address: string, clubName: string) {
  const webcal = address.replace(/^https?:\/\//, "webcal://");
  return {
    google: `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}`,
    apple: webcal,
    outlook: `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(address)}&name=${encodeURIComponent(clubName)}`,
  };
}

/**
 * Add to my calendar (the calendar spec, section 4; the mock's screen 4): a Drawer at `?add=calendar` with the
 * guardian's own link for this family (myFeedAddress(), drawn on the server from the session), the three services'
 * buttons, the link to copy, and Make a new link and Turn off this link, each behind a ConfirmDialog. With no link
 * yet, one press makes it. While the club has calendar links off, its button isn't drawn and the Drawer says so.
 * `others`: the page shows events of outside calendars, which the link never holds, so the Drawer says so.
 * Every prop reaches the browser: only the guardian's own link, its services' addresses and words.
 */
export function AddToCalendar({ address, allowed, clubName, others }: { address: string | null; allowed: boolean; clubName: string; others: boolean }) {
  return (
    <Drawer param="add" value="calendar" label="Add to my calendar" variant="filled" size="lg" trigger={allowed}
      title="Add the family's calendar to your phone" description={`Your calendar app keeps it up to date by itself, every few hours.${others ? " Events from other calendars, like a school's, aren't included." : ""}`}>
      {allowed
        ? <FeedBody link={address === null ? null : { address, ...subscribeAddresses(address, clubName) }} make={makeCalendarLinkAction} remove={removeCalendarLinkAction} />
        : <Notice tone="info">Your club has turned calendar links off for now.</Notice>}
    </Drawer>
  );
}
