import "server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { readDatabaseUrl } from "@/lib/env/server";
import * as schema from "./schema";

export function createDatabase(connectionString: string) {
  const pool = new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    enableChannelBinding: true,
    allowExitOnIdle: true,
  });

  // An idle client's socket can fail independently of a request. Avoid logging its configuration.
  pool.on("error", () => console.error("Kalki database idle connection failed"));
  return { db: drizzle(pool, { schema }), pool };
}

const state = globalThis as typeof globalThis & {
  kalkiDatabase?: ReturnType<typeof createDatabase>;
};

export function getDatabase() {
  state.kalkiDatabase ??= createDatabase(readDatabaseUrl());
  return state.kalkiDatabase.db;
}
