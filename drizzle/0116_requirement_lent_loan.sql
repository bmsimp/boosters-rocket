ALTER TABLE "requirement" ADD COLUMN "lent_loan_id" uuid;--> statement-breakpoint
ALTER TABLE "requirement" ADD CONSTRAINT "requirement_lent_loan_id_lent_loan_id_fk" FOREIGN KEY ("lent_loan_id") REFERENCES "public"."lent_loan"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "requirement_lent_loan_uq" ON "requirement" USING btree ("lent_loan_id");--> statement-breakpoint
ALTER TABLE "requirement" ADD CONSTRAINT "requirement_lent_loan" CHECK ("requirement"."lent_loan_id" is null or "requirement"."kind" = 'payment');