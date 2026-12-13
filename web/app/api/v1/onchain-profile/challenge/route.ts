import type { NextRequest } from "next/server";
import { readJson } from "@/lib/auth/http";
import { onchainChallengeInput } from "@/lib/onchain-identity/contracts";
import { withOnchainAccount } from "@/lib/onchain-identity/http";

export function POST(request: NextRequest) {
  return withOnchainAccount(request, "challenge", true, async (service, identity) =>
    service.issueChallenge(identity, await readJson(request, onchainChallengeInput, 1024)),
  );
}
