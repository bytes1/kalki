import type { NextRequest } from "next/server";
import { readJson } from "@/lib/auth/http";
import { completeDelegationInput } from "@/lib/social-signing/contracts";
import { withSocialAccount } from "@/lib/social-signing/http";

export function GET(request: NextRequest) {
  return withSocialAccount(request, null, async (service, identity) => ({
    devices: await service.listDevices(identity.userId),
  }));
}

export function POST(request: NextRequest) {
  return withSocialAccount(request, { action: "authorize", count: 12 }, async (service, identity) => ({
    device: await service.complete(identity, await readJson(request, completeDelegationInput, 16_384)),
  }), 201);
}
