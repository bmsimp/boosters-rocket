CREATE TABLE "parent_connected_account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"parent_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"account_id" text NOT NULL,
	"shown_email" text,
	"how" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "parent_connected_account" ADD CONSTRAINT "parent_connected_account_parent_id_parent_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."parent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "parent_connected_account_provider_account_uq" ON "parent_connected_account" USING btree ("provider","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "parent_connected_account_parent_provider_uq" ON "parent_connected_account" USING btree ("parent_id","provider");