import type { NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/auth/http";
import { withOnchainAccount } from "@/lib/onchain-identity/http";

const empty = z.strictObject({});

export function POST(request: NextRequest) {
  return withOnchainAccount(request, "reconcile", true, async (service, identity) => {
    await readJson(request, empty, 256);
    return service.reconcileOwn(identity.userId);
  });
}
