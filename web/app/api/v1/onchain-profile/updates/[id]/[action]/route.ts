import type { NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/auth/http";
import { onchainSubmittedInput, onchainWitnessInput } from "@/lib/onchain-identity/contracts";
import { withOnchainAccount } from "@/lib/onchain-identity/http";
import { SocialFailure } from "@/lib/social-signing/errors";
import { publicId } from "@/lib/social-signing/validation";

const target = z.object({ id: publicId, action: z.enum(["reserve", "submitted", "cancel"]) });
const empty = z.strictObject({});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; action: string }> }) {
  const parsed = target.safeParse(await params);
  const action = parsed.success ? parsed.data.action : "unknown";
  return withOnchainAccount(request, "update:" + action, action === "reserve", async (service, identity) => {
    if (!parsed.success) throw new SocialFailure(404, "INVALID_ACTION", "Unknown update action.");
    const { id } = parsed.data;
    if (action === "reserve") {
      const { witness } = await readJson(request, onchainWitnessInput, 8500);
      return service.reserveUpdate(identity.userId, id, witness);
    }
    if (action === "submitted") {
      const { hash } = await readJson(request, onchainSubmittedInput, 256);
      return service.markUpdateSubmitted(identity.userId, id, hash);
    }
    await readJson(request, empty, 256);
    return service.cancelUpdate(identity.userId, id);
  });
}
