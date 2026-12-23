CREATE TABLE "genie_gates" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"confirmation_id" text,
	"total_inr" integer,
	"needs_reconfirm" boolean DEFAULT false NOT NULL,
	"previewed_at" timestamp with time zone,
	"reconfirm_asked_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "genie_gates" ADD CONSTRAINT "genie_gates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;