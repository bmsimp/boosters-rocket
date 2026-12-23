import { PageHeader } from "@/app/components/ui";

/** Every shop page while the shop is closed, whatever the address, so it never says which items there are. */
export function ShopClosed({ clubName }: { clubName: string }) {
  return <main className="wrap single"><PageHeader title={`${clubName} shop`} lede="The shop isn't open right now." /></main>;
}
