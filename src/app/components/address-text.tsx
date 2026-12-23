import { Fragment } from "react";
import { addressLines, type ShipAddress } from "@/lib/store/shipping-rules";

/** A shipped order's address as text, a line for each part: on its family's own order page, and on staff's To ship. */
export function AddressText({ address }: { address: ShipAddress }) {
  return <p>{addressLines(address).map((l, i) => <Fragment key={i}>{i > 0 && <br />}{l}</Fragment>)}</p>;
}
