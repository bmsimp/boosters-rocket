import type { ReactNode } from "react";
import type { SignedRecord } from "@/lib/forms/portal-record";
import { renderBody } from "@/lib/messages/body";
import { Card, KeyValue, LocalTime } from "./ui";

/**
 * A form signed in the portal, as its record keeps it: what was signed, and who signed, each with the name on file and
 * the name they typed. The parent's page to print and the staff evidence page both draw it. The words are text, never HTML.
 */
export function SignedFormBoxes({ record, actions }: { record: SignedRecord; actions?: ReactNode }) {
  return (
    <>
      <Card title="What was signed" titleId="signed-words-h"><div className="form-words">{renderBody(record.body, { fileHref: () => "" })}</div></Card>
      <Card title="Who signed" titleId="signed-who-h" actions={actions}>
        {record.signatures.map((s) => (
          <KeyValue key={s.parentId} items={[
            { key: "file", label: "Name on file", value: s.nameOnFile },
            { key: "typed", label: "Name typed", value: s.nameTyped },
            { key: "at", label: "Signed", value: <LocalTime iso={s.signedAt} /> },
          ]} />
        ))}
      </Card>
    </>
  );
}
