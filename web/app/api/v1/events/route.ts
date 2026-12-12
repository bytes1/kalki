import type { NextRequest } from "next/server";
import { readJson } from "@/lib/auth/http";
import { signedEventInput } from "@/lib/social-signing/contracts";
import { withSocialAccount } from "@/lib/social-signing/http";

export function POST(request: NextRequest) {
  return withSocialAccount(request, { action: "event", count: 40 }, async (service, identity) => ({
    receipt: await service.ingest(identity.userId, await readJson(request, signedEventInput, 32 * 1024)),
  }));
}
