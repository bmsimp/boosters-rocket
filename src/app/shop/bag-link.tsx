"use client";
import { BagIcon } from "@/app/(parent)/store/store-parts";
import { LinkButton } from "@/app/components/ui";
import { useBagPieces } from "./browser-bag";

/** The way to the bag from the shop and an item, with how many pieces it holds. */
export function BagLink() {
  const pieces = useBagPieces();
  return <LinkButton variant="tonal" href="/shop/bag"><BagIcon />Bag ({pieces})<span className="visually-hidden">: {pieces === 1 ? "1 piece" : `${pieces} pieces`}</span></LinkButton>;
}
