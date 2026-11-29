CREATE TABLE "push_send" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subscription_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"path" text NOT NULL,
	"message_id" uuid,
	"tries" integer DEFAULT 0 NOT NULL,
	"next_try_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_send_path" CHECK ("push_send"."path" ~ '^/([A-Za-z0-9_-][A-Za-z0-9/_-]{0,199})?$')
);
--> statement-breakpoint
CREATE TABLE "push_subscription" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" text NOT NULL,
	"parent_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"messages" boolean DEFAULT true NOT NULL,
	"due_dates" boolean DEFAULT true NOT NULL,
	"shifts" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_subscription_endpoint_length" CHECK (char_length("push_subscription"."endpoint") <= 1024)
);
--> statement-breakpoint
ALTER TABLE "push_send" ADD CONSTRAINT "push_send_subscription_id_push_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."push_subscription"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_send" ADD CONSTRAINT "push_send_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."message"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscription" ADD CONSTRAINT "push_subscription_session_id_parent_auth_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."parent_auth_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscription" ADD CONSTRAINT "push_subscription_parent_id_parent_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."parent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "push_send_due_ix" ON "push_send" USING btree ("next_try_at");--> statement-breakpoint
CREATE INDEX "push_send_subscription_ix" ON "push_send" USING btree ("subscription_id");--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscription_session_uq" ON "push_subscription" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscription_endpoint_uq" ON "push_subscription" USING btree ("endpoint");--> statement-breakpoint
CREATE INDEX "push_subscription_parent_ix" ON "push_subscription" USING btree ("parent_id");