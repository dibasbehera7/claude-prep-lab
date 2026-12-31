import {
  pgTable,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  index,
} from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: text("id").primaryKey(), // Clerk user_id
  email: text("email"),
  displayName: text("display_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const userState = pgTable("user_state", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  progressJson: jsonb("progress_json").notNull(),
  configJson: jsonb("config_json").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const attemptHistory = pgTable(
  "attempt_history",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    certId: text("cert_id").notNull(),
    setId: text("set_id"),
    setTitle: text("set_title"),
    mode: text("mode"),
    isDrill: boolean("is_drill").default(false).notNull(),
    correct: integer("correct").notNull(),
    total: integer("total").notNull(),
    scaledScore: integer("scaled_score").notNull(),
    durationSec: integer("duration_sec"),
    completedAt: timestamp("completed_at", { withTimezone: true }).notNull(),
    summaryJson: jsonb("summary_json"),
  },
  (table) => [
    index("idx_attempt_history_user_completed").on(table.userId, table.completedAt),
    index("idx_attempt_history_user_cert").on(table.userId, table.certId),
  ]
);
