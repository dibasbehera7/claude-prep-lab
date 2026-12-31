import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import * as schema from "./schema.js";

/**
 * Create a per-request Drizzle client backed by Neon HTTP driver.
 * Safe for Cloudflare Workers (no persistent TCP sockets).
 */
export function createDb(databaseUrl) {
  if (!databaseUrl) return null;
  const sql = neon(databaseUrl);
  return drizzle(sql, { schema });
}
