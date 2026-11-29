"use client";
import { useId, useState } from "react";
import { Checkbox, ConfirmDialog, TextArea, type Confirmed } from "@/app/components/ui";

/**
 * Cancel this event (or it and the later ones of its series): a ConfirmDialog with the words for families and, while the
 * club allows email and someone would get it (`reach` a number above 0), "Email the families", ticked, with how many addresses it goes to. Given only what
 * it shows: the words on its buttons, the count, and the bound action, which checks every argument and reads the club's
 * switch again.
 */
export function CancelEvent({ label, cancelLabel, consequence, reach, act }: {
  label: string; cancelLabel: string; consequence: string; reach: number | null;
  act: (words: string, email: boolean) => Promise<Confirmed>;
}) {
  const [words, setWords] = useState("");
  const [email, setEmail] = useState(true);
  const id = useId();
  const press = async () => {
    const r = await act(words, reach !== null && email);
    if (r.ok) { setWords(""); setEmail(true); }
    return r;
  };
  return (
    <ConfirmDialog label={label} cancelLabel={cancelLabel} busyLabel="Cancelling…" consequence={consequence} act={press}>
      <TextArea id={`${id}-words`} label="Words for families (optional)" rows={2} maxLength={500} value={words} onChange={(e) => setWords(e.target.value)} />
      {reach !== null && (
        <Checkbox id={`${id}-email`} label="Email the families" hint={`Goes to ${reach} ${reach === 1 ? "address" : "addresses"}.`}
          checked={email} onChange={(e) => setEmail(e.target.checked)} />
      )}
    </ConfirmDialog>
  );
}
