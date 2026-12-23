import { stillHas } from "@/lib/lent/on-records";
import { stillLentWords } from "@/lib/lent/rules";
import { firstName } from "@/lib/parents/first-name";
import { recordNameWords } from "@/lib/families/words";
import { partInUse } from "@/lib/settings/parts";

/**
 * Beside every press that makes a student or a family inactive, while they have something the club lent: how many
 * pieces and of which items, and that the loans stay open (docs/agents/lent-items.md). It stops nothing. Nothing is
 * said while lending is off, or when they have nothing. `of` is the app's own record.
 */
export async function LentNote({ of }: { of: { kind: "family" | "student"; id: string } }) {
  const has = (await partInUse("lending")) ? await stillHas(of) : null;
  if (!has) return null;
  const name = recordNameWords(has.name, "student");
  return <p>{of.kind === "family" ? stillLentWords("Its students", has.pieces, has.items, true) : stillLentWords(firstName(name) ?? name, has.pieces, has.items)}</p>;
}
