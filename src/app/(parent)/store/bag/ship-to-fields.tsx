"use client";
import { ADDRESS_PART_MAX, US_STATES, type AddressErrors, type ShipAddress } from "@/lib/store/shipping-rules";
import { Select, TextInput } from "../../../components/ui";

/**
 * Where a shipped order goes: the name on the parcel and a US address, each field saying what it needs when it isn't
 * whole. What is typed is for this order alone. Each field tells a browser what it is, so it can fill it in.
 */
export function ShipToFields({ address, errors, onChange }: { address: ShipAddress; errors: AddressErrors; onChange: (field: keyof ShipAddress, value: string) => void }) {
  const field = (name: keyof ShipAddress) => ({ id: `ship-${name}`, value: address[name], error: errors[name],
    onChange: (e: { target: { value: string } }) => onChange(name, e.target.value) });
  return (
    <>
      <TextInput {...field("name")} label="Name on the parcel" autoComplete="shipping name" maxLength={ADDRESS_PART_MAX} />
      <TextInput {...field("line1")} label="Address" autoComplete="shipping address-line1" maxLength={ADDRESS_PART_MAX} />
      <TextInput {...field("line2")} label="Apartment or unit (optional)" autoComplete="shipping address-line2" maxLength={ADDRESS_PART_MAX} />
      <TextInput {...field("city")} label="City" autoComplete="shipping address-level2" maxLength={ADDRESS_PART_MAX} />
      <Select {...field("state")} label="State" autoComplete="shipping address-level1">
        <option value="">Choose a state</option>
        {US_STATES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </Select>
      <TextInput {...field("zip")} label="ZIP code" autoComplete="shipping postal-code" inputMode="numeric" maxLength={10} />
    </>
  );
}
