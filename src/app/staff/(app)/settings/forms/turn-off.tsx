"use client";
import { ConfirmDialog, LinkButton, Notice, type Confirmed } from "@/app/components/ui";

type Done = { ok: true; message: string; next?: string } | { ok: false; errors: string[] };
type Blocker = { key: string; words: string; fix: { href: string; label: string } };

/** The dialog's words. */
const TURN_OFF_WORDS = {
  label: "Turn off Documenso",
  title: "Turn off Documenso?",
  kept: "Signed forms stay in the portal and still count. Documenso's address and API token are kept, so you can turn it on again.",
  keep: "Keep it on",
  notYet: "Not yet",
} as const;

/** What turning it off means for the forms that use it, by how many they are. */
const formsWords = (n: number): string => n === 0 ? "No form uses Documenso now."
  : n === 1 ? "1 form uses Documenso. Families will see \"Not ready yet\" on it until staff choose \"Signed in the portal\" for it."
  : `${n} forms use Documenso. Families will see "Not ready yet" on them until staff choose "Signed in the portal" for each one.`;

/**
 * "Turn off Documenso" (the signing spec, section 5), on its own page. While anything is half done the button isn't
 * drawn, and the page says what is waiting and where to settle it; the press checks again. Once off, this page is
 * gone, so the person is taken to Integrations. Given only the words of what is half done, a count and the bound action.
 */
export function TurnOffSigning({ blockers, forms, act }: { blockers: Blocker[]; forms: number; act: () => Promise<Done> }) {
  if (blockers.length > 0) {
    return (
      <Notice tone="warning" title={TURN_OFF_WORDS.notYet} titleId="documenso-off-blocked-h" live="none">
        <ul className="notice-list">{blockers.map((b) => (
          <li key={b.key}><p>{b.words}</p><p><LinkButton plain variant="tonal" href={b.fix.href}>{b.fix.label}</LinkButton></p></li>
        ))}</ul>
      </Notice>
    );
  }
  const press = async (): Promise<Confirmed> => {
    const r = await act();
    if (!r.ok) return r;
    // This page is gone once Documenso is off: a whole load of Integrations, which says so.
    if (r.next) window.location.assign(r.next);
    return { ok: true, message: r.message };
  };
  return (
    <ConfirmDialog label={TURN_OFF_WORDS.label} title={TURN_OFF_WORDS.title} consequence={formsWords(forms)} cancelLabel={TURN_OFF_WORDS.keep} busyLabel="Turning off…" act={press}>
      <p>{TURN_OFF_WORDS.kept}</p>
    </ConfirmDialog>
  );
}
