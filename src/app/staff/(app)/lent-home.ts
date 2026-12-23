import type { HomeLine } from "@/plugins/types";
import { piecesLate } from "@/lib/lent/items";
import { pastDateWords } from "@/lib/lent/rules";
import { partInUse } from "@/lib/settings/parts";

/** The staff home's line while any lent piece is past its back-by date (the lent items spec, section 2). A count only, and nothing while lending is off. */
export async function lentHomeLines(): Promise<HomeLine[]> {
  const late = (await partInUse("lending")) ? await piecesLate() : 0;
  return late === 0 ? [] : [{ key: "lent", words: pastDateWords(late), detail: "Each is marked Late on its item's page.", href: "/staff/lent", link: "Open Lent items" }];
}
