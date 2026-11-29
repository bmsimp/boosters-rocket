CREATE TABLE "square_connection" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"connect_mode" text DEFAULT 'relay' NOT NULL,
	"environment" text DEFAULT 'production' NOT NULL,
	"application_id" text,
	"application_secret_ciphertext" text,
	"application_secret_key_id" text,
	"webhook_key_ciphertext" text,
	"webhook_key_key_id" text,
	"state_hash" text,
	"state_mode" text,
	"state_environment" text,
	"state_staff_user_id" uuid,
	"state_expires_at" timestamp with time zone,
	"token_mode" text,
	"token_environment" text,
	"merchant_id" text,
	"merchant_name" text,
	"location_id" text,
	"location_name" text,
	"access_token_ciphertext" text,
	"access_token_key_id" text,
	"access_expires_at" timestamp with time zone,
	"refresh_token_ciphertext" text,
	"refresh_token_key_id" text,
	"relay_forward_key" text,
	"connected_at" timestamp with time zone,
	"connected_by" uuid,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "square_connection_singleton" CHECK ("square_connection"."id" = 'singleton'),
	CONSTRAINT "square_connection_tokens_together" CHECK (("square_connection"."token_mode" is null) = ("square_connection"."access_token_ciphertext" is null) and ("square_connection"."token_mode" is null) = ("square_connection"."merchant_id" is null)),
	CONSTRAINT "square_connection_forward_key" CHECK ("square_connection"."relay_forward_key" is null or "square_connection"."relay_forward_key" ~ '^[A-Za-z0-9_-]{43}$')
);
--> statement-breakpoint
CREATE TABLE "square_payment_link" (
	"square_order_id" text PRIMARY KEY NOT NULL,
	"payment_link_id" text NOT NULL,
	"order_id" uuid NOT NULL,
	"merchant_id" text NOT NULL,
	"location_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "square_payment_link" ADD CONSTRAINT "square_payment_link_order_id_store_order_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."store_order"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "square_payment_link_order_uq" ON "square_payment_link" USING btree ("order_id");