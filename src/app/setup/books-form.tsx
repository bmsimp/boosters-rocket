"use client";
import { useState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/app/components/ui";
import { ChoiceGroup } from "@/app/components/choice-group";
import { PAYMENTS_OPTIONS } from "@/app/staff/(app)/settings/integrations/payments-choice";

type Payments = "byHand" | "none";

/** The last choice, after the accounting systems the server lists (booksOffered()), and the default (mock, screen 1). */
const NO_BOOKS =
  { value: "none", label: "No accounting system, or one we don't connect to yet", hint: "The club has no accounting system, or uses one Boosters Rocket doesn't connect to yet. Families, students, forms and volunteering work on their own." };

/**
 * "Your books": where the club keeps its books and, with none, how payments are kept track of, shown under it only
 * then. The page's one button sends both and goes on to the first Admin. Given only the systems to choose from and what was chosen before.
 */
export function BooksForm({ offered, books: initialBooks, payments: initialPayments, save }: {
  offered: { value: string; label: string; hint: string }[]; books: string; payments: Payments; save: (form: FormData) => Promise<void>;
}) {
  const [books, setBooks] = useState(initialBooks);
  const [payments, setPayments] = useState<Payments>(initialPayments);
  return (
    <form action={save} className="stack">
      <ChoiceGroup name="books" legend="Accounting system" legendHidden value={books} options={[...offered, NO_BOOKS]} cols={1} onChange={setBooks} />
      {books === "none" && (
        <ChoiceGroup name="payments" legend="Payments" hint="How the club keeps track of what families pay, when no accounting system is connected." value={payments}
          options={PAYMENTS_OPTIONS} cols={1} onChange={(v) => setPayments(v === "none" ? "none" : "byHand")} />
      )}
      <div><NextButton /></div>
    </form>
  );
}

function NextButton() {
  const { pending } = useFormStatus();
  return <Button type="submit" size="lg" busy={pending}>Next: first Admin</Button>;
}
