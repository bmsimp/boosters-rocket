import { PARTS_PLACE, partInUse, type Part } from "@/lib/settings/parts";
import { Notice } from "@/app/components/notice";

const WHAT: Record<Part, string> = { forms: "forms", volunteering: "volunteering" };

/**
 * The one line a part's staff pages carry while the club has it set to coming soon (src/lib/settings/parts.ts): what
 * families see, and where an Admin changes it. Nothing while the part is in use. The pages themselves work as ever.
 */
export async function ComingSoonLine({ part }: { part: Part }) {
  if (await partInUse(part)) return null;
  return <Notice tone="info" live="none">Families see {WHAT[part]} as coming soon. An Admin can change that in {PARTS_PLACE}.</Notice>;
}
