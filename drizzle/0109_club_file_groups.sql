CREATE TABLE "club_file_group" (
	"file_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "club_file" ADD COLUMN "audience" text DEFAULT 'everyone' NOT NULL;--> statement-breakpoint
ALTER TABLE "club_file_group" ADD CONSTRAINT "club_file_group_file_id_club_file_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."club_file"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "club_file_group" ADD CONSTRAINT "club_file_group_group_id_club_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."club_group"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "club_file_group_uq" ON "club_file_group" USING btree ("file_id","group_id");--> statement-breakpoint
CREATE INDEX "club_file_group_group_ix" ON "club_file_group" USING btree ("group_id");