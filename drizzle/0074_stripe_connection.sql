CREATE TABLE "stripe_connection" (
	"id" text PRIMARY KEY DEFAULT 'singleton' NOT NULL,
	"way" text,
	"account_id" text,
	"account_name" text,
	"livemode" boolean,
	"key_ciphertext" text,
	"key_key_id" text,
	"webhook_endpoint_id" text,
	"webhook_secret_ciphertext" text,
	"webhook_secret_key_id" text,
	"connected_at" timestamp with time zone,
	"connected_by" uuid,
	"state_hash" text,
	"state_staff_user_id" uuid,
	"state_expires_at" timestamp with time zone,
	"refusal" text,
	"refusal_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stripe_connection_singleton" CHECK ("stripe_connection"."id" = 'singleton'),
	CONSTRAINT "stripe_connection_way" CHECK ("stripe_connection"."way" IS NULL OR "stripe_connection"."way" IN ('relay', 'own')),
	CONSTRAINT "stripe_connection_account" CHECK ("stripe_connection"."account_id" IS NULL OR "stripe_connection"."account_id" ~ '^acct_[A-Za-z0-9]{1,64}$'),
	CONSTRAINT "stripe_connection_whole" CHECK (("stripe_connection"."way" IS NULL) = ("stripe_connection"."account_id" IS NULL) AND ("stripe_connection"."way" IS NULL) = ("stripe_connection"."key_ciphertext" IS NULL)
    AND ("stripe_connection"."way" IS NULL) = ("stripe_connection"."livemode" IS NULL) AND ("stripe_connection"."key_ciphertext" IS NULL) = ("stripe_connection"."key_key_id" IS NULL)),
	CONSTRAINT "stripe_connection_webhook" CHECK (("stripe_connection"."webhook_secret_ciphertext" IS NULL) = ("stripe_connection"."webhook_secret_key_id" IS NULL)
    AND ("stripe_connection"."webhook_secret_ciphertext" IS NULL) = ("stripe_connection"."webhook_endpoint_id" IS NULL)),
	CONSTRAINT "stripe_connection_state" CHECK (("stripe_connection"."state_hash" IS NULL) = ("stripe_connection"."state_expires_at" IS NULL) AND ("stripe_connection"."state_hash" IS NULL) = ("stripe_connection"."state_staff_user_id" IS NULL))
);
