import type { NextRequest } from "next/server";
import { readJson } from "@/lib/auth/http";
import { registrationInput } from "@/lib/social-signing/contracts";
import { withSocialAccount } from "@/lib/social-signing/http";

export function GET(request: NextRequest) {
  return withSocialAccount(request, null, async (service, identity) => ({
    profile: await service.ownProfile(identity.userId),
  }));
}

export function POST(request: NextRequest) {
  return withSocialAccount(request, { action: "register", count: 12 }, async (service, identity) => ({
    profile: await service.register(identity.userId, await readJson(request, registrationInput, 4_096)),
  }), 201);
}
