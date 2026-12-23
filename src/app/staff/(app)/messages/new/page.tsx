import { requireStaffPage } from "@/lib/guards";
import { familiesReached } from "@/lib/messages/staff";
import { emailReach, groupAddresses } from "@/lib/messages/mail";
import { groupChoices } from "@/lib/groups/groups";
import { can } from "@/lib/permissions/effective";
import { Card, PageHeader } from "@/app/components/ui";
import { MessageForm } from "../message-form";

export const metadata = { title: "New message" };
export const dynamic = "force-dynamic";

/** A new message: its title, its body in the rich editor, its pictures and files, who it's for, and Post. */
export default async function NewMessagePage() {
  const ctx = await requireStaffPage("Messages.Post.ReadWrite");
  const [families, emailTo, choices] = await Promise.all([familiesReached(), emailReach(), groupChoices()]);
  const addresses = emailTo === null ? null : await groupAddresses();
  const groups = choices.map((g) => ({ ...g, addresses: addresses?.get(g.id) ?? [] }));
  const mayAddGroup = can(ctx.effective, "Calendar.Groups.ReadWrite") && can(ctx.effective, "Roster.Read");
  return (
    <main className="wrap single">
      <PageHeader title="New message" back={{ href: "/staff/messages", label: "Back to Messages" }}
        lede="Families read it in the portal. You can edit it later, but not who it's for." />
      <Card>
        <MessageForm emailTo={emailTo} post={{ families, groups, mayAddGroup }} />
      </Card>
    </main>
  );
}
