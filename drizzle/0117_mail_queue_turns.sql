ALTER TABLE "absence_mail" ADD COLUMN "last_tried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "absence_mail" ADD COLUMN "try_uncounted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_mail" ADD COLUMN "last_tried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "calendar_mail" ADD COLUMN "try_uncounted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "message_mail" ADD COLUMN "last_tried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "message_mail" ADD COLUMN "try_uncounted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "store_order_mail" ADD COLUMN "last_tried_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "store_order_mail" ADD COLUMN "try_uncounted" boolean DEFAULT false NOT NULL;