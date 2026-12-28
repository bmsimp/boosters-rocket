import { LinkButton, Notice, ShowChoice } from "@/app/components/ui";
import { standingHref, type Standing } from "./standing";

const WORDS: Record<Standing, string> = { active: "Active", inactive: "Inactive", all: "All" };

/** Active, Inactive and All over a list of records nothing is ever deleted from (issue #513): the search stays as it is. */
export function StandingChoice({ here, show, typed }: { here: string; show: Standing; typed: string }) {
  return <ShowChoice current={show} options={(["active", "inactive", "all"] as const).map((s) => ({ key: s, label: WORDS[s], href: standingHref(here, s, typed) }))} />;
}

/** Who a search matches outside the view that is open, and the way to them, so nobody seems to be missing. `noun` says who: "family", "families". */
export function MatchesElsewhere({ here, show, typed, others, noun }: { here: string; show: Standing; typed: string; others: number; noun: { one: string; many: string } }) {
  if (!typed || show === "all" || others === 0) return null;
  const other = show === "active" ? "inactive" : "active";
  return (
    <Notice tone="info" live="none">
      <p>{others} {other} {others === 1 ? noun.one : noun.many} {others === 1 ? "matches" : "match"} &quot;{typed}&quot;.</p>
      <p><LinkButton variant="outlined" href={standingHref(here, other, typed)}>Show the {other} {others === 1 ? noun.one : noun.many}</LinkButton></p>
    </Notice>
  );
}
