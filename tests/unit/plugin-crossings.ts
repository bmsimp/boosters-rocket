// Every place the core reaches into QuickBooks' code today (tests/unit/plugin-boundary.test.ts), by core file: the
// plugin files it imports. Slices P2 to P7 shorten it; it ends empty. Never add to it.
export const CROSSINGS: Readonly<Record<string, readonly string[]>> = {
  "src/app/staff/(app)/parents/[id]/page.tsx": ["src/lib/roster/queries.ts", "src/lib/roster/writes.ts"],
  "src/app/staff/(app)/parents/actions.ts": ["src/lib/roster/writes.ts"],
  "src/app/staff/(app)/roster/[id]/page.tsx": ["src/lib/roster/model.ts", "src/lib/roster/operations.ts", "src/lib/roster/place.ts", "src/lib/roster/queries.ts", "src/lib/roster/queue.ts", "src/lib/roster/writes.ts", "src/plugins/quickbooks/links/ended-links.ts"],
  "src/app/staff/(app)/roster/actions.ts": ["src/lib/roster/refresh.ts"],
  "src/app/staff/(app)/roster/changes.tsx": ["src/lib/roster/model.ts", "src/lib/roster/operations.ts", "src/lib/roster/queue.ts", "src/lib/roster/shape.ts", "src/lib/roster/writes.ts"],
  "src/app/staff/(app)/roster/freshness.tsx": ["src/lib/roster/queries.ts"],
  "src/app/staff/(app)/roster/page.tsx": ["src/lib/roster/queries.ts", "src/lib/roster/writes.ts", "src/plugins/quickbooks/links/ended-links.ts", "src/plugins/quickbooks/links/links.ts"],
  "src/app/staff/(app)/roster/write-actions.ts": ["src/lib/roster/names.ts", "src/lib/roster/queue.ts", "src/lib/roster/shape.ts", "src/lib/roster/writes.ts"],
  "src/lib/families/guardian-events.ts": ["src/lib/roster/writes.ts"],
  "src/lib/parents/guardians.ts": ["src/lib/roster/source.ts", "src/lib/roster/writes.ts"],
  "src/lib/parents/people.ts": ["src/lib/roster/writes.ts"],
};
