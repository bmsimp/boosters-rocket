import { QUICKBOOKS_USE } from "@/plugins/quickbooks/connection/what-it-does";

/** What the portal does with QuickBooks (`QUICKBOOKS_USE`), on the QuickBooks settings page and in setup's step 2: two sentences. */
export function QuickBooksUse() {
  return <p>{QUICKBOOKS_USE.summary}</p>;
}
