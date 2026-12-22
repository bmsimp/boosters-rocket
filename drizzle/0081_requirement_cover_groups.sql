CREATE TABLE "requirement_cover_group" (
	"requirement_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "requirement_cover_group" ADD CONSTRAINT "requirement_cover_group_requirement_id_requirement_id_fk" FOREIGN KEY ("requirement_id") REFERENCES "public"."requirement"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_cover_group" ADD CONSTRAINT "requirement_cover_group_group_id_club_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."club_group"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "requirement_cover_group_uq" ON "requirement_cover_group" USING btree ("requirement_id","group_id");--> statement-breakpoint
CREATE INDEX "requirement_cover_group_group_ix" ON "requirement_cover_group" USING btree ("group_id");