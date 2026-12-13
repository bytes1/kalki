import type { NextRequest } from "next/server";
import { readJson } from "@/lib/auth/http";
import { onchainMintPrepareInput } from "@/lib/onchain-identity/contracts";
import { withOnchainAccount } from "@/lib/onchain-identity/http";

export function POST(request: NextRequest) {
  return withOnchainAccount(request, "mint", true, async (service, identity) =>
    service.prepareMint(identity, await readJson(request, onchainMintPrepareInput, 32_768)),
  );
}
