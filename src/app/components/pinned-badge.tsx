import { Badge } from "./ui/badge";

/** A message at the top of the club's list: the word with a pin, on the club's own tint. A label, not a status. */
export function PinnedBadge() {
  return (
    <Badge tone="club">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5.5 2h5M6.3 2v4.2L4.2 9h7.6L9.7 6.2V2M8 9v5" /></svg>Pinned
    </Badge>
  );
}
