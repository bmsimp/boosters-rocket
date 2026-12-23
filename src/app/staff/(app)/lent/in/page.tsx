import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { justTakenBack, piecesOut } from "@/lib/lent/take-back";
import { partInUse } from "@/lib/settings/parts";
import { PageHeader } from "@/app/components/ui";
import { takeBackAction, undoTakeBackAction } from "../actions";
import { TakeBack } from "./take-back";

export const metadata = { title: "Take back" };
export const dynamic = "force-dynamic";

/**
 * Take back (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 2): one box, a number or a student's name,
 * the pieces out that it finds, each taken back in one press or all a student has together, and what this person just
 * took back, with Undo. `q` is what the box starts with. Not found while lending is off. Not audited: like Hand out, it
 * names students of every family and shows no one family's data.
 */
export default async function TakeBackPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireStaffPage("Lent.Items.ReadWrite");
  if (!(await partInUse("lending"))) notFound();
  const { q } = (await searchParams) ?? {};
  const [out, justBack] = await Promise.all([piecesOut(), justTakenBack(ctx.staffUserId)]);
  return (
    <main className="wrap single">
      <PageHeader title="Take back" back={{ href: "/staff/lent", label: "Back to Lent items" }} lede={out.length === 0 ? "Nothing is lent." : undefined} />
      <TakeBack out={out} justBack={justBack} start={typeof q === "string" ? q.slice(0, 100) : ""} takeBack={takeBackAction} undo={undoTakeBackAction} />
    </main>
  );
}
