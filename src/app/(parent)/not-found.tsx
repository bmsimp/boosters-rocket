import { NotFoundWords } from "../components/not-found-words";

export const metadata = { title: "We can't find that page" };

/**
 * A parent page that answers notFound() (Payments while no accounting system is on, an id that isn't the family's):
 * the words alone, since the parent layout around it already draws the club bar, the tabs and the footer. Only a
 * signed-in parent reaches a parent page's notFound(): its guard sends anyone else away first. An address with no page
 * at all is the root not-found page's (src/app/not-found.tsx), which draws the frame itself.
 */
export default function ParentNotFound() {
  return <main className="wrap single"><NotFoundWords /></main>;
}
