"use client";
import { ADDRESS_PART_MAX, US_STATES, type AddressErrors, type ShipAddress } from "@/lib/store/shipping-rules";
import { Select, TextInput } from "./ui";

/**
 * Where a shipped order goes: the name on the parcel and a US address, each field saying what it needs when it isn't
 * whole. What is typed is for this order alone. In the family's bag each field tells a browser what it is, so it can
 * fill it in; `forStaff`, it is a family's address, and the browser is told to keep out of it. `id` starts each field's own.
 */
export function ShipToFields({ id = "ship", forStaff = false, address, errors, onChange }: {
  id?: string; forStaff?: boolean; address: ShipAddress; errors: AddressErrors; onChange: (field: keyof ShipAddress, value: string) => void;
}) {
  const fill = (what: string) => (forStaff ? "off" : `shipping ${what}`);
  const field = (name: keyof ShipAddress) => ({ id: `${id}-${name}`, value: address[name], error: errors[name],
    onChange: (e: { target: { value: string } }) => onChange(name, e.target.value) });
  return (
    <>
      <TextInput {...field("name")} label="Name on the parcel" autoComplete={fill("name")} maxLength={ADDRESS_PART_MAX} />
      <TextInput {...field("line1")} label="Address" autoComplete={fill("address-line1")} maxLength={ADDRESS_PART_MAX} />
      <TextInput {...field("line2")} label="Apartment or unit (optional)" autoComplete={fill("address-line2")} maxLength={ADDRESS_PART_MAX} />
      <TextInput {...field("city")} label="City" autoComplete={fill("address-level2")} maxLength={ADDRESS_PART_MAX} />
      <Select {...field("state")} label="State" autoComplete={fill("address-level1")}>
        <option value="">Choose a state</option>
        {US_STATES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </Select>
      <TextInput {...field("zip")} label="ZIP code" autoComplete={fill("postal-code")} inputMode="numeric" maxLength={10} />
    </>
  );
}
