import "server-only";
import { cookies } from "next/headers";
import { readAuthEnvironment } from "@/lib/env/server";
import { authService } from "./service";
import { cookieNames } from "./http";
import { AuthFailure } from "./errors";

export async function getCurrentUser() {
  const config = readAuthEnvironment();
  const token = (await cookies()).get(cookieNames(config).session)?.value;
  return token ? authService(config).lookup(token) : null;
}

export async function requireAuthenticatedUser() {
  const identity = await getCurrentUser();
  if (!identity) throw new AuthFailure(401, "AUTH_REQUIRED", "Sign in to continue.");
  return identity;
}
