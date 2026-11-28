import "server-only";
import type { AppFamilyId } from "@/lib/families/ids";
import { loadFamilyMoney } from "@/plugins/quickbooks/money/family-money";
import { loadMyBuyoutInvoices } from "@/plugins/quickbooks/money/my-buyout-invoices";
import type { HomeCards } from "@/plugins/types";
import { LocalTime } from "../../components/local-time";
import { HomeTotal, InvoiceRows, NotCurrentNote } from "./money-box";

/**
 * QuickBooks' part of Home, the slot `parent.homeCards` (stage 5's slice P4; its manifest, src/plugins/quickbooks/plugin.ts,
 * loads this file only when called): the family's money read once, then the "Payments as of" line under the family's
 * name, the note for figures not current over To do, each open invoice as a To do row with its Pay, and the total owed
 * beside the lists. A buy-out's invoice is named as such, from the family's own buy-outs only, as on Payments. The
 * family is `familyId`, the session's (ctx.familyId), and nothing else. Parent code, in the folder of QuickBooks' parent
 * page (a plugin route, tests/unit/plugin-boundary.test.ts): it moves into the plugin's own folder in slice P7.
 */
export async function quickBooksHomeCards(familyId: AppFamilyId): Promise<HomeCards> {
  const money = await loadFamilyMoney(familyId);
  const buyouts = await loadMyBuyoutInvoices(familyId);
  const f = money.figures;
  return {
    lede: f?.asOf ? <>Payments as of <LocalTime iso={f.asOf} /></> : null,
    todoNote: f && !f.current ? <NotCurrentNote /> : null,
    todoRows: f ? <InvoiceRows f={f} today={money.today} buyouts={buyouts} /> : null,
    todoOpen: f?.open.length ?? 0,
    figures: f !== null,
    side: <HomeTotal money={money} buyouts={buyouts} />,
  };
}
