import Link from "next/link";
import type { ShowOption } from "./menu";

/**
 * Two or three short choices of what a list or a page shows (Upcoming, Past and Cancelled; Active, Inactive and All), as
 * links in the connected button group, so Back and a shared address work. Every part is the same width, and nothing
 * changes size when one is chosen. `label` names the group for a screen reader. Four or more are `ShowMenu`.
 */
export function ShowChoice({ label = "Show", options, current }: { label?: string; options: ShowOption[]; current: string }) {
  return (
    <nav className="connected" aria-label={label}>
      <div className="connected-options">
        {options.map((o) => <Link key={o.key} className="connected-option" href={o.href} aria-current={o.key === current ? "page" : undefined}><span>{o.label}</span></Link>)}
      </div>
    </nav>
  );
}
