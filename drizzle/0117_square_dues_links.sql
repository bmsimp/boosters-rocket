ALTER TABLE "square_payment_link" ALTER COLUMN "order_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "square_payment_link" ADD COLUMN "dues_payment_id" uuid;--> statement-breakpoint
ALTER TABLE "square_payment_link" ADD CONSTRAINT "square_payment_link_dues_payment_id_dues_payment_id_fk" FOREIGN KEY ("dues_payment_id") REFERENCES "public"."dues_payment"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "square_payment_link_dues_uq" ON "square_payment_link" USING btree ("dues_payment_id");--> statement-breakpoint
ALTER TABLE "square_payment_link" ADD CONSTRAINT "square_payment_link_one_use" CHECK (("square_payment_link"."order_id" is null) <> ("square_payment_link"."dues_payment_id" is null));