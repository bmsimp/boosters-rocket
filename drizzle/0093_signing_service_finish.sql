ALTER TABLE "signature_request" DROP CONSTRAINT "signature_request_portal";--> statement-breakpoint
ALTER TABLE "signed_form_evidence" DROP CONSTRAINT "signed_form_evidence_document";--> statement-breakpoint
DROP INDEX "signature_request_envelope_uq";--> statement-breakpoint
ALTER TABLE "form_withdrawal" ALTER COLUMN "signed_in" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "form_withdrawal" ALTER COLUMN "document_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "signed_form_evidence" ALTER COLUMN "signed_in" DROP DEFAULT;--> statement-breakpoint
-- The old primary key goes with its column, before the new one is made.
ALTER TABLE "form_withdrawal" DROP COLUMN "envelope_id";--> statement-breakpoint
ALTER TABLE "form_withdrawal" ADD CONSTRAINT "form_withdrawal_pk" PRIMARY KEY("signed_in","document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "signature_request_document_uq" ON "signature_request" USING btree ("signed_in","document_id") WHERE document_id is not null;--> statement-breakpoint
ALTER TABLE "signature_request" DROP COLUMN "envelope_id";--> statement-breakpoint
ALTER TABLE "signature_request" DROP COLUMN "envelope_status";--> statement-breakpoint
ALTER TABLE "signed_form_evidence" DROP COLUMN "envelope_id";--> statement-breakpoint
ALTER TABLE "signature_request" ADD CONSTRAINT "signature_request_document" CHECK ("signature_request"."document_id" is null or "signature_request"."signed_in" is not null);--> statement-breakpoint
ALTER TABLE "signature_request" ADD CONSTRAINT "signature_request_portal" CHECK ("signature_request"."signed_in" is distinct from 'portal' or ("signature_request"."document_id" is null and "signature_request"."state" in ('waiting', 'complete')));--> statement-breakpoint
ALTER TABLE "signed_form_evidence" ADD CONSTRAINT "signed_form_evidence_document" CHECK (("signed_form_evidence"."signed_in" = 'portal') = ("signed_form_evidence"."document_id" is null));