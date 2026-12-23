ALTER TABLE "message" ADD COLUMN "family_id" uuid;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_family_ix" ON "message" USING btree ("family_id");--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_family_with_audience" CHECK (("message"."audience" = 'family') = ("message"."family_id" is not null) or ("message"."family_id" is null and "message"."deleted_at" is not null));