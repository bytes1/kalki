import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import { authJson } from "@/lib/auth/http";
import { requestToken } from "@/lib/payments/contracts";
import { cancelRequest, expiredRequest, readRequest } from "@/lib/payments/destinations";
import { withPayments } from "@/lib/payments/http";
import { paymentsConfig } from "@/lib/payments/provider";
import { SocialFailure } from "@/lib/social-signing/errors";
import { socialError } from "@/lib/social-signing/http";

type Context = { params: Promise<{ token: string }> };
async function target({ params }: Context) {
  const token = requestToken.safeParse((await params).token);
  if (!token.success) throw expiredRequest();
  return token.data;
}
export async function GET(_request: NextRequest, context: Context) {
  try {
    if (!paymentsConfig() || !process.env.DATABASE_URL) throw new SocialFailure(503, "PAYMENTS_DISABLED", "Preprod payments are unavailable.");
    return authJson(await readRequest(getDatabase(), await target(context)));
  } catch (error) { return socialError(error); }
}
export function DELETE(request: NextRequest, context: Context) {
  return withPayments(request, "cancel-request", async (db, identity) => cancelRequest(db, identity, await target(context)));
}
