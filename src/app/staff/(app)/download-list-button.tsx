import { LinkButton, type ButtonVariant } from "@/app/components/ui";

/** Download this list (issue #341): the list on the page as a spreadsheet, narrowed by the page's search, and a question's by its choice, when there is one. */
export function DownloadListButton({ href, find = "", choice = "", variant = "outlined" }: { href: string; find?: string; choice?: string; variant?: ButtonVariant }) {
  const narrowed = [...(find ? [`q=${encodeURIComponent(find)}`] : []), ...(choice ? [`choice=${encodeURIComponent(choice)}`] : [])].join("&");
  return <LinkButton variant={variant} plain href={narrowed ? `${href}?${narrowed}` : href}>Download this list</LinkButton>;
}
