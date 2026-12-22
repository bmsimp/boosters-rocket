CREATE TABLE "form_signature" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"parent_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"form_title" text NOT NULL,
	"typed_name" text NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"signed_at" timestamp with time zone NOT NULL,
	"ip" "inet",
	"user_agent" text,
	"ended_at" timestamp with time zone,
	CONSTRAINT "form_signature_typed_name" CHECK (char_length("form_signature"."typed_name") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "form_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requirement_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"body" text NOT NULL,
	"sha256" text NOT NULL,
	"saved_by" uuid,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "form_version_n_positive" CHECK ("form_version"."n" >= 1)
);
--> statement-breakpoint
ALTER TABLE "signed_form_evidence" ALTER COLUMN "envelope_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "signature_request" ADD COLUMN "signed_in" text;--> statement-breakpoint
ALTER TABLE "signed_form_evidence" ADD COLUMN "signed_in" text DEFAULT 'documenso' NOT NULL;--> statement-breakpoint
ALTER TABLE "form_signature" ADD CONSTRAINT "form_signature_request_id_signature_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."signature_request"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_signature" ADD CONSTRAINT "form_signature_version_id_form_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."form_version"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "form_version" ADD CONSTRAINT "form_version_requirement_id_requirement_id_fk" FOREIGN KEY ("requirement_id") REFERENCES "public"."requirement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- Every request that has a document, or had one that ended, is Documenso's: nothing else could make one before this.
UPDATE "signature_request" SET "signed_in" = 'documenso' WHERE "envelope_id" IS NOT NULL OR "state" <> 'not_opened';--> statement-breakpoint
CREATE UNIQUE INDEX "form_signature_open_uq" ON "form_signature" USING btree ("request_id","parent_id") WHERE ended_at is null;--> statement-breakpoint
CREATE INDEX "form_signature_version_ix" ON "form_signature" USING btree ("version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "form_version_n_uq" ON "form_version" USING btree ("requirement_id","n");--> statement-breakpoint
ALTER TABLE "signature_request" ADD CONSTRAINT "signature_request_portal" CHECK ("signature_request"."signed_in" is distinct from 'portal' or ("signature_request"."envelope_id" is null and "signature_request"."state" in ('waiting', 'complete')));--> statement-breakpoint
ALTER TABLE "signed_form_evidence" ADD CONSTRAINT "signed_form_evidence_document" CHECK (("signed_form_evidence"."signed_in" = 'portal') = ("signed_form_evidence"."envelope_id" is null));