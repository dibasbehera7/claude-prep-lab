-- Initial schema for Claude Certifications Exam Prep Lab (Neon Postgres + Drizzle)
-- You can apply this via `npm run db:push` OR by running this SQL in Neon SQL Editor.

CREATE TABLE IF NOT EXISTS "users" (
  "id" text PRIMARY KEY NOT NULL,
  "email" text,
  "display_name" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "user_state" (
  "user_id" text PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "progress_json" jsonb NOT NULL,
  "config_json" jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "attempt_history" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "cert_id" text NOT NULL,
  "set_id" text,
  "set_title" text,
  "mode" text,
  "is_drill" boolean DEFAULT false NOT NULL,
  "correct" integer NOT NULL,
  "total" integer NOT NULL,
  "scaled_score" integer NOT NULL,
  "duration_sec" integer,
  "completed_at" timestamp with time zone NOT NULL,
  "summary_json" jsonb
);

CREATE INDEX IF NOT EXISTS "idx_attempt_history_user_completed"
  ON "attempt_history" ("user_id", "completed_at");

CREATE INDEX IF NOT EXISTS "idx_attempt_history_user_cert"
  ON "attempt_history" ("user_id", "cert_id");
