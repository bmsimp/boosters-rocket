import type { StaffCtx } from "@/lib/guards";
import { groupChoices } from "@/lib/groups/groups";
import { emailReach, groupAddresses } from "@/lib/messages/mail";
import { familiesReached } from "@/lib/messages/staff";
import { can } from "@/lib/permissions/effective";
import type { MessageGroupOffer } from "./message-form";

/** What the form offers for a message that isn't to one family: everyone, or the club's active groups, with whom each reaches. */
export async function formChoices(ctx: StaffCtx): Promise<{ emailTo: number | null; post: { families: number; groups: MessageGroupOffer[]; mayAddGroup: boolean } }> {
  const [families, emailTo, choices] = await Promise.all([familiesReached(), emailReach(), groupChoices()]);
  const addresses = emailTo === null ? null : await groupAddresses();
  return { emailTo, post: { families, groups: choices.map((g) => ({ ...g, addresses: addresses?.get(g.id) ?? [] })),
    mayAddGroup: can(ctx.effective, "Calendar.Groups.ReadWrite") && can(ctx.effective, "Roster.Read") } };
}
