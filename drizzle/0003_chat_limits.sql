ALTER TABLE "carts" ADD COLUMN "chat_diet" text;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "chat_allergens" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "chat_custom_allergens" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "chat_budget_inr" integer;