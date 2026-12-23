-- A signing service is a plugin (docs/superpowers/specs/2026-12-21-signing-design.md, section 5): a document is kept by the
-- service's key and its id there, under names no one service owns. This adds the new columns and fills them; 0093 drops the
-- old ones. The two can't be undone by an older release: going back past them needs a restore of a backup made before.
ALTER TABLE "form_withdrawal" ADD COLUMN "signed_in" text;--> statement-breakpoint
ALTER TABLE "form_withdrawal" ADD COLUMN "document_id" text;--> statement-breakpoint
ALTER TABLE "signature_request" ADD COLUMN "document_id" text;--> statement-breakpoint
ALTER TABLE "signature_request" ADD COLUMN "document_status" text;--> statement-breakpoint
ALTER TABLE "signed_form_evidence" ADD COLUMN "document_id" text;--> statement-breakpoint
-- Every document there is, is Documenso's: nothing else could make one before this.
UPDATE "form_withdrawal" SET "signed_in" = 'documenso', "document_id" = "envelope_id";--> statement-breakpoint
UPDATE "signature_request" SET "document_id" = "envelope_id", "document_status" = "envelope_status",
	"signed_in" = CASE WHEN "envelope_id" IS NOT NULL THEN coalesce("signed_in", 'documenso') ELSE "signed_in" END
WHERE "envelope_id" IS NOT NULL OR "envelope_status" IS NOT NULL;--> statement-breakpoint
UPDATE "signed_form_evidence" SET "document_id" = "envelope_id" WHERE "envelope_id" IS NOT NULL;--> statement-breakpoint
-- A signer's id in the service is text, whatever the service counts in. The signers keep their order.
UPDATE "signature_request" SET "signers" = (
	SELECT jsonb_agg(CASE WHEN jsonb_typeof(s.value->'recipientId') = 'number' THEN jsonb_set(s.value, '{recipientId}', to_jsonb(s.value->>'recipientId')) ELSE s.value END ORDER BY s.n)
	FROM jsonb_array_elements("signature_request"."signers") WITH ORDINALITY AS s(value, n))
WHERE jsonb_path_exists("signers", '$[*].recipientId ? (@.type() == "number")');--> statement-breakpoint
-- A club that has connected Documenso has it on. With none connected it starts off, and is turned on under Integrations.
UPDATE "setting" SET "value" = "value" || '["documenso"]'::jsonb, "updated_at" = now()
WHERE "key" = 'plugins.on' AND jsonb_typeof("value") = 'array' AND NOT "value" ? 'documenso'
	AND EXISTS (SELECT 1 FROM "setting" f WHERE f."key" = 'forms' AND f."value"->>'origin' IS NOT NULL);
