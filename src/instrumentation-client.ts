import { formSent, pageAsked } from "./app/components/page-on-its-way";

/** Next.js calls this as it starts going to a page. Nothing is measured or sent: it only lets a press go ahead of a link's page. */
export function onRouterTransitionStart(): void {
  pageAsked(window.event);
}

window.addEventListener("submit", formSent, true);
