import type { NextRequest } from "next/server";
import { readJson } from "@/lib/auth/http";
import { issueDelegationInput } from "@/lib/social-signing/contracts";
import { withSocialAccount } from "@/lib/social-signing/http";

export function POST(request: NextRequest) {
  return withSocialAccount(request, { action: "challenge", count: 12 }, async (service, identity) => ({
    challenge: await service.issue(identity, await readJson(request, issueDelegationInput, 2_048)),
  }), 201);
}
