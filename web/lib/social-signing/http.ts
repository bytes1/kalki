import "server-only";
import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import { requireAuthenticatedUser } from "@/lib/auth/current-user";
import { AuthFailure } from "@/lib/auth/errors";
import { authError, authJson, requireOrigin } from "@/lib/auth/http";
import { rateLimit } from "@/lib/auth/rate-limit";
import { readAuthEnvironment } from "@/lib/env/server";
import { socialService, SocialFailure } from "./service";

type Account = Awaited<ReturnType<typeof requireAuthenticatedUser>>;
type Operation = (service: ReturnType<typeof socialService>, account: Account) => Promise<object>;

export async function withSocialAccount(
  request: NextRequest,
  limit: { action: string; count: number } | null,
  operation: Operation,
  successStatus = 200,
) {
  try {
    const config = readAuthEnvironment();
    if (limit) requireOrigin(request, config);
    const identity = await requireAuthenticatedUser();
    const db = getDatabase();
    if (limit) await rateLimit(db, "social:" + limit.action + ":" + identity.userId, limit.count, 60);
    return authJson(await operation(socialService(db, config), identity), successStatus);
  } catch (error) {
    return socialError(error);
  }
}

export function socialError(error: unknown) {
  if (error instanceof AuthFailure && error.code === "RATE_LIMITED") {
    const response = authJson({ error: { code: error.code, message: "Too many requests. Try again shortly." } }, 429);
    if (error.retryAfter) response.headers.set("Retry-After", String(error.retryAfter));
    return response;
  }
  if (error instanceof AuthFailure) return authError(error);
  if (error instanceof SocialFailure) {
    return authJson({ error: { code: error.code, message: error.message } }, error.status);
  }
  return authJson({ error: { code: "SOCIAL_UNAVAILABLE", message: "Kalki profiles are temporarily unavailable." } }, 503);
}
