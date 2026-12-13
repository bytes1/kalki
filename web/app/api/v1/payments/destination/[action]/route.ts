import type { NextRequest } from "next/server";
import { readJson } from "@/lib/auth/http";
import { destinationInput, destinationVerify } from "@/lib/payments/contracts";
import { issueDestination, verifyDestination } from "@/lib/payments/destinations";
import { withPayments } from "@/lib/payments/http";
import { SocialFailure } from "@/lib/social-signing/errors";

export async function POST(request: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  const { action } = await params;
  return withPayments(request, "destination-" + (action === "challenge" ? "challenge" : "verify"), async (db, owner, _payments, origin) => {
    if (action === "challenge") return issueDestination(db, owner, origin, await readJson(request, destinationInput, 1024));
    if (action === "verify") return verifyDestination(db, owner, origin, await readJson(request, destinationVerify, 22_000));
    throw new SocialFailure(404, "INVALID_ACTION", "Unknown destination action.");
  });
}
