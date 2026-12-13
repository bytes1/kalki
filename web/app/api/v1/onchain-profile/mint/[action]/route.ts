import type { NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/auth/http";
import { onchainSubmittedInput, onchainWitnessInput } from "@/lib/onchain-identity/contracts";
import { withOnchainAccount } from "@/lib/onchain-identity/http";
import { SocialFailure } from "@/lib/social-signing/errors";

const target = z.object({ action: z.enum(["approval", "reserve", "submitted", "cancel"]) });
const empty = z.strictObject({});

export async function POST(request: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  const parsed = target.safeParse(await params);
  const action = parsed.success ? parsed.data.action : "unknown";
  return withOnchainAccount(request, "mint:" + action, action === "reserve", async (service, identity) => {
    if (!parsed.success) throw new SocialFailure(404, "INVALID_ACTION", "Unknown mint action.");
    if (action === "reserve") {
      const { witness } = await readJson(request, onchainWitnessInput, 8500);
      return service.reserveMint(identity.userId, witness);
    }
    if (action === "submitted") {
      const { hash } = await readJson(request, onchainSubmittedInput, 256);
      return service.markMintSubmitted(identity.userId, hash);
    }
    await readJson(request, empty, 256);
    if (action === "approval") return service.mintApproval(identity.userId);
    return service.cancelMint(identity.userId);
  });
}
