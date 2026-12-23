CREATE TABLE "message_group" (
	"message_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "audience" text DEFAULT 'everyone' NOT NULL;--> statement-breakpoint
ALTER TABLE "message_group" ADD CONSTRAINT "message_group_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_group" ADD CONSTRAINT "message_group_group_id_club_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."club_group"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "message_group_uq" ON "message_group" USING btree ("message_id","group_id");--> statement-breakpoint
CREATE INDEX "message_group_group_ix" ON "message_group" USING btree ("group_id");