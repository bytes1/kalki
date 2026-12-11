import "server-only";
import { sql } from "drizzle-orm";
import { authRateLimits } from "@/db/schema";
import type { getDatabase } from "@/db";
import { AuthFailure } from "./errors";

export type AuthDatabase = ReturnType<typeof getDatabase>;

export async function rateLimit(db: AuthDatabase, key: string, limit: number, seconds: number) {
  const window = seconds * 1000;
  const start = Math.floor(Date.now() / window) * window;
  const windowStart = new Date(start);
  const expiresAt = new Date(start + window);
  const [hit] = await db.insert(authRateLimits).values({ key, windowStart, expiresAt })
    .onConflictDoUpdate({
      target: [authRateLimits.key, authRateLimits.windowStart],
      set: { count: sql`${authRateLimits.count} + 1` },
      setWhere: sql`${authRateLimits.count} < ${limit}`,
    })
    .returning({ count: authRateLimits.count });

  if (!hit) {
    const retry = Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 1000));
    throw new AuthFailure(429, "RATE_LIMITED", "Too many sign-in attempts. Try again shortly.", retry);
  }
}
