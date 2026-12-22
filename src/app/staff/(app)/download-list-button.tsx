import { LinkButton } from "@/app/components/ui";

/** Download this list (issue #341): the list on the page as a spreadsheet, narrowed by the page's search when there is one. */
export function DownloadListButton({ href, find = "" }: { href: string; find?: string }) {
  return <LinkButton variant="outlined" plain href={find ? `${href}?q=${encodeURIComponent(find)}` : href}>Download this list</LinkButton>;
}
