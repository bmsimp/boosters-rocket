"use client";
import { ConfirmDialog, LinkButton, Notice, type Confirmed } from "@/app/components/ui";

type Done = { ok: true; message: string; next?: string } | { ok: false; errors: string[] };
type Blocker = { key: string; words: string; fix: { href: string; label: string } };

/** The dialog's words. */
const TURN_OFF_WORDS = {
  label: "Turn off Documenso",
  title: "Turn off Documenso?",
  kept: "Signed forms and Documenso's settings are kept.",
  keep: "Keep it on",
  notYet: "Not yet",
  gone: "If Documenso is gone for good, you can turn it off without waiting.",
  anyway: "Turn off Documenso anyway",
  anywayTitle: "Turn off Documenso anyway?",
} as const;

/** What turning it off means for the forms that use it, by how many they are. */
const formsWords = (n: number): string => n === 0 ? "No form uses Documenso now."
  : n === 1 ? "Families will see \"Not ready yet\" on 1 form until staff write it in the portal, under Seasons."
  : `Families will see "Not ready yet" on ${n} forms until staff write them in the portal, under Seasons.`;

/** What turning it off without waiting leaves behind. */
function leftWords(left: { unfinished: number; copies: number }): string {
  const words = [
    ...(left.unfinished === 0 ? [] : [left.unfinished === 1 ? "Any signatures on 1 unfinished form are lost, and the family signs again once staff write the form in the portal, under Seasons."
      : `Any signatures on ${left.unfinished} unfinished forms are lost, and families sign again once staff write the forms in the portal, under Seasons.`]),
    ...(left.copies === 0 ? [] : [left.copies === 1 ? "1 signed form still counts, but its signed copy stays only in Documenso."
      : `${left.copies} signed forms still count, but their signed copies stay only in Documenso.`]),
  ];
  return words.length > 0 ? words.join(" ") : "Documents waiting to be withdrawn stay in Documenso.";
}

/**
 * "Turn off Documenso" (the signing spec, section 5), on its own page. While anything is half done the button isn't
 * drawn, and the page says what is waiting and where to settle it; the press checks again. Below that is the way out for
 * a Documenso that is gone for good, which says what is lost. Once off, this page is gone, so the person is taken to
 * Integrations. Given only the words of what is half done, counts and the bound actions.
 */
export function TurnOffSigning({ blockers, forms, left, act, actAnyway }: { blockers: Blocker[]; forms: number; left: { unfinished: number; copies: number }; act: () => Promise<Done>; actAnyway: () => Promise<Done> }) {
  const press = (run: () => Promise<Done>) => async (): Promise<Confirmed> => {
    const r = await run();
    if (!r.ok) return r;
    // This page is gone once Documenso is off: a whole load of Integrations, which says so.
    if (r.next) window.location.assign(r.next);
    return { ok: true, message: r.message };
  };
  if (blockers.length > 0) {
    return (
      <>
      <Notice tone="warning" title={TURN_OFF_WORDS.notYet} titleId="documenso-off-blocked-h" live="none">
        <ul className="notice-list">{blockers.map((b) => (
          <li key={b.key}><p>{b.words}</p><p><LinkButton plain variant="tonal" href={b.fix.href}>{b.fix.label}</LinkButton></p></li>
        ))}</ul>
      </Notice>
      <p>{TURN_OFF_WORDS.gone}</p>
      <ConfirmDialog label={TURN_OFF_WORDS.anyway} title={TURN_OFF_WORDS.anywayTitle} consequence={leftWords(left)} cancelLabel={TURN_OFF_WORDS.keep} busyLabel="Turning off…" act={press(actAnyway)} />
      </>
    );
  }
  return (
    <ConfirmDialog label={TURN_OFF_WORDS.label} title={TURN_OFF_WORDS.title} consequence={formsWords(forms)} cancelLabel={TURN_OFF_WORDS.keep} busyLabel="Turning off…" act={press(act)}>
      <p>{TURN_OFF_WORDS.kept}</p>
    </ConfirmDialog>
  );
}
