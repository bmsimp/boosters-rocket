CREATE TABLE "calendar_mail" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"event_ids" uuid[] NOT NULL,
	"revision" integer NOT NULL,
	"was_when" text,
	"was_place" text,
	"address" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"reason" text,
	"sent_at" timestamp with time zone,
	"next_try_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_mail_address_lower" CHECK ("calendar_mail"."address" = lower(btrim("calendar_mail"."address"))),
	CONSTRAINT "calendar_mail_reason_length" CHECK ("calendar_mail"."reason" is null or char_length("calendar_mail"."reason") <= 200),
	CONSTRAINT "calendar_mail_events" CHECK (cardinality("calendar_mail"."event_ids") >= 1 and cardinality("calendar_mail"."event_ids") <= 60 and "calendar_mail"."event_ids"[1] = "calendar_mail"."event_id"),
	CONSTRAINT "calendar_mail_was" CHECK ("calendar_mail"."kind" = 'changed' or ("calendar_mail"."was_when" is null and "calendar_mail"."was_place" is null))
);
--> statement-breakpoint
ALTER TABLE "calendar_mail" ADD CONSTRAINT "calendar_mail_event_id_club_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."club_event"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "calendar_mail_address_uq" ON "calendar_mail" USING btree ("event_id","kind","revision","address");--> statement-breakpoint
CREATE INDEX "calendar_mail_queued_ix" ON "calendar_mail" USING btree ("status") WHERE status = 'queued';