import type { NextRequest } from "next/server";
import { withOnchainAccount } from "@/lib/onchain-identity/http";

export function GET(request: NextRequest) {
  return withOnchainAccount(request, null, false, (service, identity) =>
    service.ownRegistration(identity.userId),
  );
}
