import type { DuesToPay } from "@/lib/dues/my-dues";
import { LinkButton } from "../components/ui";

/**
 * The family's one button for its dues, on Home and on Season: the way to pay while something can be paid, and once
 * everything left is being paid, the quieter way to that payment. Nothing while there is neither.
 */
export function DuesButton({ button }: { button: DuesToPay["button"] }) {
  if (!button) return null;
  return (
    <div className="box-foot">
      <LinkButton size="lg" variant={button.to === "pay" ? "filled" : "tonal"} href={button.href}>{button.to === "pay" ? "Pay your dues" : button.to === "payment" ? "See your payment" : "See your payments"}</LinkButton>
    </div>
  );
}
