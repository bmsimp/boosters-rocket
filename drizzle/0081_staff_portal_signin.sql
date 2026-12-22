CREATE TABLE "staff_auth_passkey" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"public_key" text NOT NULL,
	"user_id" text NOT NULL,
	"credential_id" text NOT NULL,
	"counter" bigint NOT NULL,
	"device_type" text NOT NULL,
	"backed_up" boolean NOT NULL,
	"transports" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"aaguid" text,
	"last_used_at" timestamp with time zone,
	"origin" text
);
--> statement-breakpoint
CREATE TABLE "staff_signin_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"purpose" text NOT NULL,
	"staff_user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "staff_auth_passkey" ADD CONSTRAINT "staff_auth_passkey_user_id_staff_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."staff_auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_signin_token" ADD CONSTRAINT "staff_signin_token_staff_user_id_staff_user_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "staff_auth_passkey_user_ix" ON "staff_auth_passkey" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_auth_passkey_credential_id_uq" ON "staff_auth_passkey" USING btree ("credential_id");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_signin_token_one_live_uq" ON "staff_signin_token" USING btree ("staff_user_id","purpose") WHERE used_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_signin_token_hash_uq" ON "staff_signin_token" USING btree ("token_hash");