CREATE TABLE "message_scheduled" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"written_by" uuid NOT NULL,
	"title" text NOT NULL,
	"body" jsonb NOT NULL,
	"audience" text NOT NULL,
	"family_id" uuid,
	"email" boolean NOT NULL,
	"file_ids" uuid[] NOT NULL,
	"post_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"reason" text,
	"failed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_scheduled_family_with_audience" CHECK (("message_scheduled"."audience" = 'family') = ("message_scheduled"."family_id" is not null)),
	CONSTRAINT "message_scheduled_reason_when_stopped" CHECK (("message_scheduled"."state" = 'stopped') = ("message_scheduled"."reason" is not null)),
	CONSTRAINT "message_scheduled_title_length" CHECK (char_length("message_scheduled"."title") between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "message_scheduled_group" (
	"scheduled_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message_file" ADD COLUMN "scheduled_id" uuid;--> statement-breakpoint
ALTER TABLE "message_scheduled" ADD CONSTRAINT "message_scheduled_written_by_staff_user_id_fk" FOREIGN KEY ("written_by") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_scheduled" ADD CONSTRAINT "message_scheduled_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_scheduled_group" ADD CONSTRAINT "message_scheduled_group_scheduled_id_message_scheduled_id_fk" FOREIGN KEY ("scheduled_id") REFERENCES "public"."message_scheduled"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_scheduled_group" ADD CONSTRAINT "message_scheduled_group_group_id_club_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."club_group"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_scheduled_due_ix" ON "message_scheduled" USING btree ("state","post_at");--> statement-breakpoint
CREATE INDEX "message_scheduled_written_by_ix" ON "message_scheduled" USING btree ("written_by");--> statement-breakpoint
CREATE INDEX "message_scheduled_family_ix" ON "message_scheduled" USING btree ("family_id");--> statement-breakpoint
CREATE UNIQUE INDEX "message_scheduled_group_uq" ON "message_scheduled_group" USING btree ("scheduled_id","group_id");--> statement-breakpoint
CREATE INDEX "message_scheduled_group_group_ix" ON "message_scheduled_group" USING btree ("group_id");--> statement-breakpoint
ALTER TABLE "message_file" ADD CONSTRAINT "message_file_scheduled_id_message_scheduled_id_fk" FOREIGN KEY ("scheduled_id") REFERENCES "public"."message_scheduled"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_file_scheduled_ix" ON "message_file" USING btree ("scheduled_id");