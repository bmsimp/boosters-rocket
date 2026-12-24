"use client";
import { useEffect, useRef, useState } from "react";
import { ActionOutcome, Button, Card, Checkbox, Notice } from "@/app/components/ui";
import { safely } from "@/app/components/action-error";
import { notificationView, type NotificationFacts } from "./notification-view";
import { FAILED, readFacts, turnOnHere, worker, type Kinds, type Result } from "./notification-device";
import { saveNotificationKindsAction, turnOffNotificationsAction } from "./notification-actions";

/** What Due dates covers, leaving out a part the club has set to coming soon. */
function dueHint(forms: boolean, volunteering: boolean): string {
  if (forms && volunteering) return "Forms, payments and volunteer hours due soon";
  if (forms) return "Forms and payments due soon";
  if (volunteering) return "Payments and volunteer hours due soon";
  return "Payments due soon";
}
const NONE_TICKED: Result = { ok: false, errors: ["Tick at least one kind, or turn notifications off."] };

/**
 * This device's notifications, on the Display page: one switch per kind and one button. It is given whether the
 * server keeps notifications on for this session and with which kinds, the portal's public push key, which the
 * browser needs to subscribe (it is public by design: the private half never leaves the server), and whether the
 * club uses volunteering (`shifts`: while it is coming soon the shifts choice is left out, and kept as it was saved)
 * and forms (`forms`: Due dates' line leaves out a part that is coming soon).
 * `everythingEmailed`: false for a parent who turned club messages' emails off, who is then not told their email gets
 * everything. Nothing else about the person, and nothing about the family.
 */
export function NotificationSettings({ on, kinds: saved, publicKey, shifts: showShifts, forms, everythingEmailed }: { on: boolean; kinds: Kinds; publicKey: string; shifts: boolean; forms: boolean; everythingEmailed: boolean }) {
  const [facts, setFacts] = useState<NotificationFacts | null>(null);
  const [kinds, setKinds] = useState<Kinds>(saved);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ round: number; result: Result } | null>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  // What the browser can do is unknowable on the server, so it is read after mount, and again when `on` changes.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setFacts(readFacts(on)); }, [on]);
  useEffect(() => { if (answer) answerRef.current?.focus(); }, [answer]);
  const view = notificationView(facts);
  if (view === "unknown") return null;

  const done = (result: Result) => { setAnswer((a) => ({ round: (a?.round ?? 0) + 1, result })); setBusy(false); };
  // A choice left out doesn't count as one ticked.
  const none = !kinds.messages && !kinds.dueDates && !(showShifts && kinds.shifts);
  const turnOn = async () => {
    if (busy) return;
    if (none) return done(NONE_TICKED);
    setBusy(true);
    const r = await turnOnHere(publicKey, kinds);
    if (r !== "not-allowed" && r !== "dropped") return done(r);
    // Refused: the blocked notice says what to do, with no second message.
    setFacts(readFacts(on)); setBusy(false);
  };
  const save = async () => {
    if (busy) return;
    if (none) return done(NONE_TICKED);
    setBusy(true);
    done(await safely(() => saveNotificationKindsAction(kinds), FAILED));
  };
  const turnOff = async () => {
    if (busy) return;
    setBusy(true);
    const r = await safely(() => turnOffNotificationsAction(), FAILED);
    if (r.ok) {
      try { await (await (await worker())?.pushManager.getSubscription())?.unsubscribe(); } catch { /* the server's row is gone, which is what counts */ }
    }
    done(r);
  };
  const tick = (k: keyof Kinds) => (e: React.ChangeEvent<HTMLInputElement>) => setKinds({ ...kinds, [k]: e.target.checked });

  return (
    <Card title="Notifications" titleId="notifications-h" description={showShifts
      ? "Get a notice on this device when the club posts a message, something is due, or you're volunteering tomorrow."
      : "Get a notice on this device when the club posts a message or something is due."}>
      {view === "ios-install" && <Notice tone="info" live="none">On an iPhone, notifications need iOS 16.4 or later. Add the portal to your Home Screen first (below), then open it from there to turn them on.</Notice>}
      {view === "unsupported" && <Notice tone="info" live="none">This browser can&apos;t show notifications from the portal.{everythingEmailed && " Your email still gets everything."}</Notice>}
      {view === "blocked" && <Notice tone="warning" live="none">Notifications are blocked for this site. Allow them in your browser or phone settings, then come back here.</Notice>}
      {(view === "off" || view === "on") && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void (view === "on" ? save() : turnOn()); }}>
          <fieldset className="checks">
            <legend>Tell me about</legend>
            <Checkbox id="push-messages" label="Club messages" checked={kinds.messages} onChange={tick("messages")} />
            <Checkbox id="push-due" label="Due dates" hint={dueHint(forms, showShifts)} checked={kinds.dueDates} onChange={tick("dueDates")} />
            {showShifts && <Checkbox id="push-shifts" label="Volunteer shifts" hint="The day before a shift you signed up for, and when a waitlist place opens" checked={kinds.shifts} onChange={tick("shifts")} />}
          </fieldset>
          {view === "off" && <p className="hint">{everythingEmailed && "Your email still gets everything. "}The notice never shows amounts or names.</p>}
          <div className="row-actions">
            {view === "off"
              ? <Button type="submit" busy={busy}>Turn on notifications</Button>
              : <><Button type="submit" variant="tonal" busy={busy}>Save choices</Button>
                <Button variant="text" onClick={() => { void turnOff(); }} aria-disabled={busy || undefined}>Turn off notifications</Button></>}
          </div>
        </form>
      )}
      {view === "blocked" && on && (
        <div className="row-actions"><Button variant="text" onClick={() => { void turnOff(); }} busy={busy}>Turn off notifications</Button></div>
      )}
      {answer && <ActionOutcome key={answer.round} state={answer.result} ref={answerRef} />}
    </Card>
  );
}
