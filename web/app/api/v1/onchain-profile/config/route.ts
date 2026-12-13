import { authJson } from "@/lib/auth/http";
import { onchainIdentityConfig } from "@/lib/onchain-identity/service";

export function GET() {
  return authJson(onchainIdentityConfig());
}
