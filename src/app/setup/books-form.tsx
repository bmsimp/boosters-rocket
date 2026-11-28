"use client";
import { useState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/app/components/ui";
import { ChoiceGroup } from "@/app/components/choice-group";
import { PAYMENTS_OPTIONS } from "@/app/staff/(app)/settings/integrations/payments-choice";

type Books = "quickbooks" | "none";
type Payments = "byHand" | "none";

/** The accounting systems setup offers, No accounting system the default (mock, screen 1). */
const BOOKS_OPTIONS = [
  { value: "quickbooks", label: "QuickBooks Online", hint: "Families see what they owe and pay online. The first Admin connects it after setup." },
  { value: "none", label: "No accounting system, or one we don't connect to yet", hint: "The club has no accounting system, or uses one Boosters Rocket doesn't connect to yet. Families, students, forms and volunteering work on their own." },
];

/**
 * "Your books": where the club keeps its books and, with none, how payments are kept track of, shown under it only
 * then. The page's one button sends both and goes on to the first Admin. Given only what was chosen before.
 */
export function BooksForm({ books: initialBooks, payments: initialPayments, save }: {
  books: Books; payments: Payments; save: (form: FormData) => Promise<void>;
}) {
  const [books, setBooks] = useState<Books>(initialBooks);
  const [payments, setPayments] = useState<Payments>(initialPayments);
  return (
    <form action={save} className="stack">
      <ChoiceGroup name="books" legend="Accounting system" legendHidden value={books} options={BOOKS_OPTIONS} cols={1}
        onChange={(v) => setBooks(v === "quickbooks" ? "quickbooks" : "none")} />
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
