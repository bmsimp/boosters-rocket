import { LinkButton } from "@/app/components/ui";
/**
 * Where staff ask Boosters Rocket for help: its support page, which gives the address to write to and what to put in
 * (the portal's address, what happened, and any "Intuit reference" shown here). Staff pages only, on the Health page and
 * Settings, QuickBooks: a parent asks their own club.
 */
export const SUPPORT_PAGE = "https://boostersrocket.com/support";

export function SupportLine() {
  return <p><LinkButton plain variant="outlined" href={SUPPORT_PAGE}>Need help? Contact Boosters Rocket support</LinkButton></p>;
}
