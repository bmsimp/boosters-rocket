CREATE TABLE "staff_authenticator" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"secret_key_id" text NOT NULL,
	"last_used_step" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staff_backup_code" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"code_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "staff_authenticator" ADD CONSTRAINT "staff_authenticator_user_id_staff_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."staff_auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_backup_code" ADD CONSTRAINT "staff_backup_code_user_id_staff_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."staff_auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_authenticator_user_uq" ON "staff_authenticator" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_backup_code_hash_uq" ON "staff_backup_code" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "staff_backup_code_user_ix" ON "staff_backup_code" USING btree ("user_id");