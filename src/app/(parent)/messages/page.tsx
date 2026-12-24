import { requireParentPage } from "@/lib/guards";
import { SEARCH_AFTER, typedSearch } from "@/lib/messages/search";
import { FindMessage } from "@/app/components/find-message";
import { myMessages } from "@/lib/messages/parent";
import { Card, EmptyState, PageHeader } from "@/app/components/ui";
import { MessageList } from "./message-parts";

export const metadata = { title: "Messages" };
export const dynamic = "force-dynamic";

/**
 * Every message the club has posted that is for this parent, the pinned one first and the rest newest first (spec section 5), with "New" on those this parent hasn't opened:
 * read and new are this parent's own (ctx.parentId), never their family's or another guardian's. No tab: Home's card
 * and quiet line lead here. With `?q=`, those of them that have the words typed (Find a message, there once they have
 * more than ten).
 */
export default async function MessagesPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireParentPage("/messages");
  const q = ((await searchParams) ?? {}).q, typed = typedSearch(q);
  const rows = await myMessages(ctx.parentId, typed);
  return (
    <main className="wrap single">
      <PageHeader title="Messages" lede="News from the club." back={{ href: "/", label: "Back to Home" }} />
      <Card>
        {(q !== undefined || rows.length > SEARCH_AFTER) && <FindMessage here="/messages" typed={typed} found={rows.length > 0} />}
        {rows.length > 0 ? <MessageList rows={rows} label={rows[0]!.pinned ? "Messages, the pinned one first, then the newest" : "Messages, the newest first"} />
          : !typed && <EmptyState title="No messages yet">When the club posts news for families, you&apos;ll read it here.</EmptyState>}
      </Card>
    </main>
  );
}
