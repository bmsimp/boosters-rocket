import { pageAsked, stayForPress } from "./app/components/page-on-its-way";

/** Next.js calls this as it starts going to a page. Nothing is measured or sent: it only lets a press go ahead of that page. */
export function onRouterTransitionStart(_url: string, kind: "push" | "replace" | "traverse"): void {
  pageAsked(kind);
}

window.addEventListener("submit", stayForPress, true);
