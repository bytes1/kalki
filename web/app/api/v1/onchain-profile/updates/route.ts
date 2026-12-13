import type { NextRequest } from "next/server";
import { readJson } from "@/lib/auth/http";
import { onchainUpdatePrepareInput } from "@/lib/onchain-identity/contracts";
import { withOnchainAccount } from "@/lib/onchain-identity/http";

export function POST(request: NextRequest) {
  return withOnchainAccount(request, "update", true, async (service, identity) =>
    service.prepareUpdate(identity, await readJson(request, onchainUpdatePrepareInput, 32_768)),
  );
}
