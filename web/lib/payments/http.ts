import "server-only";
import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import { readAuthEnvironment } from "@/lib/env/server";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { withSocialAccount } from "@/lib/social-signing/http";
import { SocialFailure } from "@/lib/social-signing/errors";
import { blockfrost, paymentsConfig } from "./provider";
import { paymentService } from "./service";
import type { PaymentIdentity } from "./destinations";

export function withPayments(request: NextRequest, action: string | null, run: (
  db: AuthDatabase, identity: PaymentIdentity, service: ReturnType<typeof paymentService>, origin: string,
) => Promise<object>) {
  return withSocialAccount(request, action ? { action: "payment:" + action, count: action === "reconcile" ? 16 : 10 } : null, async (_social, identity) => {
    const config = paymentsConfig();
    if (!config || identity.networkScope !== "preprod") throw new SocialFailure(503, "PAYMENTS_DISABLED", "Preprod payment verification is unavailable.");
    const db = getDatabase();
    return run(db, identity, paymentService(db, blockfrost(config.key), config.depth), readAuthEnvironment().origin);
  });
}
