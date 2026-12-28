import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { requireStaffPage } from "@/lib/guards";
import { accountingOn } from "@/plugins";
import { listPeople, type PersonRow } from "@/lib/parents/directory";
import { getParentSettings } from "@/lib/parents/settings";
import { Button, Card, DataTable, EmptyState, LocalTime, Notice, PageHeader, StatusBadge, TextInput, Toolbar } from "@/app/components/ui";
import { countShown, inView, readStanding, type Standing } from "../standing";
import { MatchesElsewhere, StandingChoice } from "../standing-choice";
import { accessTone } from "./access-state";

export const metadata = { title: "Parents" };
export const dynamic = "force-dynamic";

const HERE = "/staff/parents", NOUN = { one: "person", many: "people" };

/** A person's sign-in to each of their families, level with the family's name; first, that they are blocked, when no family's own words say so. */
function signins(p: PersonRow): ReactNode[] {
  const blocked = p.blocked && !p.families.some((f) => f.kind === "blocked") && <span className="t-line"><StatusBadge tone="neutral">Blocked</StatusBadge></span>;
  if (p.families.length === 0) return [blocked || null];
  return p.families.map((f, i) => <Fragment key={f.guardianId}>{i === 0 && blocked}<StatusBadge tone={accessTone(f.kind, p.wayIn)}>{f.words}</StatusBadge></Fragment>);
}

/** The people a view shows, a row each: who, their address, when they last signed in, their welcome, and each family with their sign-in to it. */
function People({ people, show, typed }: { people: PersonRow[]; show: Standing; typed: string }) {
  const count = countShown(people.length, show, NOUN);
  return (
    <DataTable caption={typed ? <>{count} matching &quot;{typed}&quot;</> : `${count}, by name`} rows={people} rowKey={(p) => p.parentId} columns={[
      { key: "name", header: "Person", rowHeader: true, sorted: "ascending", cell: (p) => <Link href={`/staff/parents/${p.parentId}`}>{p.name}</Link> },
      { key: "email", header: "Email", cell: (p) => p.email },
      { key: "last", header: "Last signed in", cell: (p) => (p.lastSigninAt ? <LocalTime iso={p.lastSigninAt} /> : "Never") },
      { key: "welcome", header: "Welcome email", cell: (p) => (p.welcomedAt ? <>Sent <LocalTime iso={p.welcomedAt} /></> : "Not sent yet") },
      // Family names are text here, never links: a previous company's row carries that company's ID.
      { key: "families", header: "Families", cell: () => null, lines: (p) => (p.families.length === 0 ? ["No families"] : p.families.map((f) => f.familyName)) },
      { key: "signin", header: "Sign-in", cell: () => null, lines: signins },
    ]} />
  );
}

export default async function ParentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireStaffPage("Parents.ReadWrite");
  const sp = await searchParams;
  const typed = (typeof sp.q === "string" ? sp.q : "").slice(0, 100);
  const show = readStanding(sp.show);
  const [matched, settings, on] = await Promise.all([listPeople(typed), getParentSettings(), accountingOn()]);
  const { rows: people, others } = inView(matched, show);
  const books = on?.nouns?.books;
  return (
    <main className="wrap single">
      <PageHeader title="Parents" lede={books && `A change in ${books} never gives or ends a sign-in.`} />
      {!settings.signin && <Notice tone="warning">Parent sign-ins are off, so nobody can sign in. An Admin turns them on under Parent sign-ins.</Notice>}

      <Card title="People" titleId="people-h">
        <StandingChoice here={HERE} show={show} typed={typed} />
        <form method="get" role="search">
          {show !== "active" && <input type="hidden" name="show" value={show} />}
          <Toolbar label="Search the parents">
            <TextInput id="parents-q" label="Find a person by name or email" name="q" type="search" defaultValue={typed} autoComplete="off" />
            <Button type="submit" variant="outlined">Find</Button>
          </Toolbar>
        </form>
        {people.length > 0 ? <People people={people} show={show} typed={typed} />
          : !typed ? <EmptyState title={matched.length === 0 ? "Nobody yet." : `Nobody is ${show}.`} />
          : others === 0 && <Notice tone="info">Nobody matches.</Notice>}
        <MatchesElsewhere here={HERE} show={show} typed={typed} others={others} noun={NOUN} />
      </Card>
    </main>
  );
}
