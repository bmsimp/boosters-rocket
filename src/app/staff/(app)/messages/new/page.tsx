import { notFound } from "next/navigation";
import { requireStaffPage, type StaffCtx } from "@/lib/guards";
import { writeAudit } from "@/lib/audit/log";
import { familyRecordAt } from "@/lib/families/address";
import { oneFamily } from "@/lib/messages/family-words";
import { FAMILY_PERMISSION, familyToMessage, seesOneFamily } from "@/lib/messages/staff";
import { familyReach } from "@/lib/messages/mail";
import { Card, PageHeader } from "@/app/components/ui";
import { familyPage } from "../../family-pages";
import { formChoices } from "../form-choices";
import { MessageForm } from "../message-form";

export const metadata = { title: "New message" };
export const dynamic = "force-dynamic";

/**
 * A new message: its title, its body in the rich editor, its pictures and files, who it's for, when it posts, and Post or Schedule message. With `?family=`,
 * from Message this family on a family's page, it is for that family alone (toOneFamily()); the choice here never offers one.
 */
export default async function NewMessagePage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireStaffPage("Messages.Post.ReadWrite");
  const asked = ((await searchParams) ?? {}).family;
  if (asked !== undefined) return toOneFamily(ctx, asked);
  const choices = await formChoices(ctx);
  return (
    <main className="wrap single">
      <PageHeader title="New message" back={{ href: "/staff/messages", label: "Back to Messages" }}
        lede="Families read it in the portal. Once it posts, you can edit it, but not who it's for." />
      <Card>
        <MessageForm {...choices} />
      </Card>
    </main>
  );
}

/**
 * The form for one family. Not found, the same for each, without the permission, for anything that isn't a family
 * record's id, and for an inactive family. It shows a family's name and how many can read it, so the read is recorded first.
 */
async function toOneFamily(ctx: StaffCtx, asked: string | string[]) {
  const familyId = seesOneFamily(ctx.effective) && typeof asked === "string" ? await familyRecordAt(asked) : null;
  const fam = familyId && (await familyToMessage(familyId));
  if (!familyId || !fam) notFound();
  await writeAudit({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, action: "roster.family.read", permission: FAMILY_PERMISSION,
    targetType: "family", targetId: String(familyId), ip: ctx.ip });
  const reach = await familyReach(familyId);
  return (
    <main className="wrap single">
      <PageHeader title="New message" back={{ href: familyPage(familyId), label: "Back to the family" }}
        lede="Only this family's parents, and staff who may message one family, can read it. You can edit it later." />
      <Card>
        <MessageForm emailTo={reach.addresses} noneGet={reach.allStopped} toFamily={{ id: String(familyId), words: oneFamily(fam.name), parents: reach.parents }} />
      </Card>
    </main>
  );
}
