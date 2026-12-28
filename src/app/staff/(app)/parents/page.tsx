import Link from "next/link";
import { requireStaffPage } from "@/lib/guards";
import { accountingOn } from "@/plugins";
import { listPeople, type PersonRow } from "@/lib/parents/directory";
import { getParentSettings } from "@/lib/parents/settings";
import { Button, Card, DataTable, EmptyState, LocalTime, Notice, PageHeader, StateWords, StatusBadge, TextInput, Toolbar } from "@/app/components/ui";
import { accessTone } from "./access-state";

export const metadata = { title: "Parents" };
export const dynamic = "force-dynamic";

/** Everyone the portal knows, a row each: who, their address, when they last signed in, their welcome, and each family. */
function People({ people, typed }: { people: PersonRow[]; typed: string }) {
  return (
    <DataTable caption={typed ? <>{people.length} matching &quot;{typed}&quot;</> : "Everyone, by name"} rows={people} rowKey={(p) => p.parentId} columns={[
      { key: "name", header: "Person", rowHeader: true, sorted: "ascending", cell: (p) => (
        <><Link href={`/staff/parents/${p.parentId}`}>{p.name}</Link>{p.blocked && <StateWords state="waived" words="Blocked" />}</>) },
      { key: "email", header: "Email", cell: (p) => p.email },
      { key: "signin", header: "Last signed in", cell: (p) => (p.lastSigninAt ? <LocalTime iso={p.lastSigninAt} /> : "Never") },
      { key: "welcome", header: "Welcome email", cell: (p) => (p.welcomedAt ? <>Sent <LocalTime iso={p.welcomedAt} /></> : "Not sent yet") },
      // Family names are text here, never links: a previous company's row carries that company's ID.
      { key: "families", header: "Families", cell: (p) => (p.families.length === 0 ? "No families"
        : p.families.map((f) => <span key={f.guardianId} className="t-line">{f.familyName}: <StatusBadge tone={accessTone(f.kind, p.wayIn)}>{f.words}</StatusBadge></span>)) },
    ]} />
  );
}

export default async function ParentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireStaffPage("Parents.ReadWrite");
  const sp = await searchParams;
  const typed = (typeof sp.q === "string" ? sp.q : "").slice(0, 100);
  const [people, settings, on] = await Promise.all([listPeople(typed), getParentSettings(), accountingOn()]);
  const books = on?.nouns?.books;
  return (
    <main className="wrap single">
      <PageHeader title="Parents" lede={books && `A change in ${books} never gives or ends a sign-in.`} />
      {!settings.signin && <Notice tone="warning">Parent sign-ins are off, so nobody can sign in. An Admin turns them on under Parent sign-ins.</Notice>}

      <Card title="People" titleId="people-h">
        <form method="get" role="search">
          <Toolbar label="Search the parents">
            <TextInput id="parents-q" label="Find a person by name or email" name="q" type="search" defaultValue={typed} autoComplete="off" />
            <Button type="submit" variant="outlined">Find</Button>
          </Toolbar>
        </form>
        {people.length === 0 ? (typed ? <Notice tone="info">Nobody matches.</Notice> : <EmptyState title="Nobody yet." />) : <People people={people} typed={typed} />}
      </Card>
    </main>
  );
}
