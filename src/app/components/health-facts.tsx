import { LEFT_BLANK, NOTHING_TO_TELL, type HealthDetails } from "@/lib/student-health/rules";
import { KeyValue, type KeyValueItem } from "./ui/key-value";

/**
 * What a guardian wrote about one student, as text only: the same for the guardian, a reader and the printed sheet. An
 * empty box always says it was left blank, never "none". `more`: a last line of the page's own (the sheet's Checked).
 */
export function HealthFacts({ details: d, more }: { details: HealthDetails; more?: KeyValueItem }) {
  const text = (key: string, label: string, value: string) => ({ key, label, value: value || LEFT_BLANK });
  return (
    <div className="health-facts">
      {d.nothing && <p>{NOTHING_TO_TELL}</p>}
      <KeyValue items={[
        ...(d.nothing ? [] : [text("allergies", "Allergies", d.allergies), text("medicines", "Medicines", d.medicines), text("other", "Anything else", d.other)]),
        ...d.contacts.map((c, i) => ({ key: `contact-${i}`, label: i === 0 ? "Emergency contact" : "Second contact", value: `${c.name}, ${c.relation}, ${c.phone}` })),
        more,
      ]} />
    </div>
  );
}
