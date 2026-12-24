"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { safely } from "@/app/components/action-error";
import { IosInstallSteps } from "@/app/components/pwa/ios-install-steps";
import type { InstallDevice } from "@/app/components/pwa/install-platform";
import type { NotificationOfferProps } from "@/lib/push/offer";
import { ActionOutcome, Button, Card, Notice } from "../components/ui";
import { FAILED, readDevice, readFacts, turnOnHere, type Result } from "./display/notification-device";
import { notificationView, offerForm } from "./display/notification-view";
import { putNotificationOfferAwayAction } from "./notification-offer-actions";
import { NOTIFICATION_OFFER_COPY as WORDS } from "./notification-offer-copy";

/** What the browser said, and the offer as it was then made: a redraw that takes the offer back can't change its words. */
type Seen = { form: ReturnType<typeof offerForm>; device: InstallDevice; shifts: boolean; emailed: boolean };
type Said = "turnedOn" | "putAway" | "blocked";

/**
 * Home's offer of notifications, right below To do (docs/agents/push.md, "The offer on Home"). The server says whether
 * to make it (`publicKey`, null for no offer: notificationOfferFor()); the browser says which form: one press that
 * turns every kind on, as the Display page does, or an iPhone's Home Screen steps. Nothing where notifications are
 * blocked or can't work.
 *
 * Home always mounts it, with no offer too. An answer (turned on, or "Not now", whose cookie redraws the page) makes the
 * server take the offer back at once, and the box must keep its place to go on saying what happened until the parent
 * leaves. Given only the public push key, whether volunteering is in use and whether this parent's email gets everything.
 *
 * Until it has read the browser it draws an empty, hidden placeholder, so the server's HTML and the first draw agree and
 * a browser test can tell "not read yet" from "nothing to offer".
 */
export function NotificationOffer({ publicKey, volunteering, everythingEmailed }: NotificationOfferProps) {
  const [seen, setSeen] = useState<Seen | null>(null);
  const [busy, setBusy] = useState<"on" | "not-now" | null>(null);
  const [failed, setFailed] = useState<{ round: number; result: Result } | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  // One press at a time is acted on. The permission prompt alone holds nothing: a browser may leave an ignored one
  // unanswered, and "Not now" must still work.
  const taken = useRef(false);
  const saidRef = useRef<HTMLDivElement>(null);
  const failedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Known only in the browser, after mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (publicKey) setSeen({ form: offerForm(notificationView(readFacts(false))), device: readDevice(), shifts: volunteering, emailed: everythingEmailed });
  }, [publicKey, volunteering, everythingEmailed]);
  useEffect(() => { if (said) saidRef.current?.focus(); }, [said]);
  useEffect(() => { if (failed) failedRef.current?.focus(); }, [failed]);

  if (said) {
    return (
      <div>
        <Notice tone={said === "blocked" ? "warning" : "done"} ref={saidRef} tabIndex={-1}>{WORDS[said]}</Notice>
        <p><Link className="link-line" href="/display">{WORDS.display}</Link></p>
      </div>
    );
  }
  // While a press is on its way the box stays, though the page may already be drawn again without the offer.
  if (!publicKey && !busy) return null;
  if (!seen) return <div hidden data-notification-offer="pending" />;
  if (!seen.form) return null;

  const fail = (result: Result) => setFailed((f) => ({ round: (f?.round ?? 0) + 1, result }));
  const turnOn = async () => {
    if (taken.current || !publicKey) return;
    setFailed(null);
    const r = await turnOnHere(publicKey, { messages: true, dueDates: true, shifts: seen.shifts }, () => {
      if (taken.current) return false;
      taken.current = true;
      setBusy("on");
      return true;
    });
    if (r === "dropped") return;
    // Closed without choosing: the offer stays and says nothing.
    if (r === "not-allowed") { if (!taken.current && Notification.permission === "denied") { taken.current = true; setSaid("blocked"); } return; }
    setBusy(null);
    if (r.ok) setSaid("turnedOn"); else { taken.current = false; fail(r); }
  };
  const notNow = async () => {
    if (taken.current) return;
    taken.current = true;
    setBusy("not-now"); setFailed(null);
    const r = await safely<{ ok: true } | Extract<Result, { ok: false }>>(() => putNotificationOfferAwayAction(), FAILED);
    setBusy(null);
    if (r.ok) setSaid("putAway"); else { taken.current = false; fail(r); }
  };

  const steps = seen.form === "steps";
  const putAway = <Button variant={steps ? "outlined" : "text"} aria-disabled={busy !== null || undefined} onClick={() => void notNow()}>{WORDS.notNow}</Button>;
  return (
    <Card title={WORDS.title} titleId="notification-offer-h" className="notification-offer"
      actions={steps ? putAway : (
        <>
          <Button busy={busy === "on"} aria-disabled={busy !== null || undefined} onClick={() => void turnOn()}>{WORDS.turnOn}</Button>
          {putAway}
        </>
      )}>
      {steps ? (
        <>
          <p>{WORDS.stepsFirst}</p>
          {(seen.device === "ios" || seen.device === "ios-in-app") && <IosInstallSteps device={seen.device} />}
          <p className="install-first">{WORDS.stepsThen}</p>
        </>
      ) : <p>{seen.shifts ? WORDS.body : WORDS.bodyNoShifts}{seen.emailed && ` ${WORDS.stillEmailed}`}</p>}
      {failed && <ActionOutcome key={failed.round} state={failed.result} ref={failedRef} />}
    </Card>
  );
}
