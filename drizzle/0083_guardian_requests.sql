CREATE TABLE "guardian_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"family_id" uuid NOT NULL,
	"asked_by" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"note" text,
	"answered_by" uuid,
	"answered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guardian_request_state" CHECK ("guardian_request"."state" in ('waiting', 'added', 'declined', 'taken_back')),
	CONSTRAINT "guardian_request_name_length" CHECK (char_length("guardian_request"."name") between 1 and 100),
	CONSTRAINT "guardian_request_email_length" CHECK (char_length("guardian_request"."email") between 3 and 320),
	CONSTRAINT "guardian_request_answered_at" CHECK (("guardian_request"."state" = 'waiting') = ("guardian_request"."answered_at" is null)),
	CONSTRAINT "guardian_request_answered_by" CHECK (("guardian_request"."state" in ('added', 'declined')) = ("guardian_request"."answered_by" is not null)),
	CONSTRAINT "guardian_request_note" CHECK ("guardian_request"."note" is null or "guardian_request"."state" = 'declined'),
	CONSTRAINT "guardian_request_note_length" CHECK ("guardian_request"."note" is null or char_length("guardian_request"."note") between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "guardian_request" ADD CONSTRAINT "guardian_request_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guardian_request" ADD CONSTRAINT "guardian_request_asked_by_parent_id_fk" FOREIGN KEY ("asked_by") REFERENCES "public"."parent"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guardian_request" ADD CONSTRAINT "guardian_request_answered_by_staff_user_id_fk" FOREIGN KEY ("answered_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "guardian_request_waiting_uq" ON "guardian_request" USING btree ("family_id","asked_by","email") WHERE "guardian_request"."state" = 'waiting';--> statement-breakpoint
CREATE INDEX "guardian_request_asked_ix" ON "guardian_request" USING btree ("family_id","asked_by","created_at");--> statement-breakpoint
CREATE INDEX "guardian_request_state_ix" ON "guardian_request" USING btree ("state","created_at");