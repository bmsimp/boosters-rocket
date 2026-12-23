CREATE TABLE "requirement_answer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requirement_id" uuid NOT NULL,
	"family_id" uuid,
	"student_id" uuid,
	"choice_id" uuid NOT NULL,
	"answered_by_parent" uuid,
	"answered_by_staff" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requirement_answer_one_subject" CHECK (num_nonnulls("requirement_answer"."family_id", "requirement_answer"."student_id") = 1),
	CONSTRAINT "requirement_answer_one_answerer" CHECK (num_nonnulls("requirement_answer"."answered_by_parent", "requirement_answer"."answered_by_staff") = 1)
);
--> statement-breakpoint
ALTER TABLE "requirement" ADD COLUMN "question" jsonb;--> statement-breakpoint
ALTER TABLE "requirement_answer" ADD CONSTRAINT "requirement_answer_requirement_id_requirement_id_fk" FOREIGN KEY ("requirement_id") REFERENCES "public"."requirement"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_answer" ADD CONSTRAINT "requirement_answer_family_id_family_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."family"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_answer" ADD CONSTRAINT "requirement_answer_student_id_student_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."student"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_answer" ADD CONSTRAINT "requirement_answer_answered_by_parent_parent_id_fk" FOREIGN KEY ("answered_by_parent") REFERENCES "public"."parent"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requirement_answer" ADD CONSTRAINT "requirement_answer_answered_by_staff_staff_user_id_fk" FOREIGN KEY ("answered_by_staff") REFERENCES "public"."staff_user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "requirement_answer_family_uq" ON "requirement_answer" USING btree ("requirement_id","family_id");--> statement-breakpoint
CREATE UNIQUE INDEX "requirement_answer_student_uq" ON "requirement_answer" USING btree ("requirement_id","student_id");--> statement-breakpoint
CREATE INDEX "requirement_answer_family_ix" ON "requirement_answer" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "requirement_answer_student_ix" ON "requirement_answer" USING btree ("student_id");--> statement-breakpoint
ALTER TABLE "requirement" ADD CONSTRAINT "requirement_question" CHECK (("requirement"."kind" = 'question') = ("requirement"."question" is not null));