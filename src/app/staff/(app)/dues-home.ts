import type { HomeLine } from "@/plugins/types";
import { duesToLookAtCount } from "@/lib/dues/staff";

/** The staff home's line while any dues payment needs a person (the online dues spec, section 3). A count only, the same as the page's Needs a look. */
export async function duesHomeLines(): Promise<HomeLine[]> {
  const n = await duesToLookAtCount();
  return n === 0 ? [] : [{ key: "dues", words: `${n} dues ${n === 1 ? "payment needs" : "payments need"} a look`, detail: "", href: "/staff/payments", link: "Open Dues payments" }];
}
