import "server-only";
import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { readAuthEnvironment } from "@/lib/env/server";
import { SocialFailure } from "@/lib/social-signing/errors";
import { withSocialAccount } from "@/lib/social-signing/http";
import { ANCHOR_NETWORK } from "./contracts";
import { anchorConfig, blockfrostAnchor } from "./provider";
import { anchorService, type AnchorOperator } from "./service";

export function createRuntimeAnchorService(db: AuthDatabase) {
  const env = readAuthEnvironment();
  const cfg = anchorConfig();
  return {
    env,
    cfg,
    service: anchorService(db, {
      origin: env.origin,
      confirmationDepth: cfg.chain?.depth ?? 3,
      maxBatchSize: cfg.maxBatchSize,
      operatorCredentials: cfg.operatorCredentials,
      chain: cfg.chain ? blockfrostAnchor(cfg.chain.key) : null,
    }),
  };
}

export function withAnchorOperator(
  request: NextRequest,
  action: string | null,
  requireProvider: boolean,
  run: (
    service: ReturnType<typeof anchorService>,
    operator: AnchorOperator,
    origin: string,
  ) => Promise<object>,
) {
  return withSocialAccount(
    request,
    action ? { action: "anchor:" + action, count: action === "reconcile" ? 20 : 10 } : null,
    async (_social, identity) => {
      if (identity.networkScope !== ANCHOR_NETWORK) {
        throw new SocialFailure(503, "ANCHOR_UNAVAILABLE", "Event anchoring requires Cardano Preprod.");
      }
      const { env, cfg, service } = createRuntimeAnchorService(getDatabase());
      if (requireProvider && !cfg.chain) {
        throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "Cardano Preprod provider is not configured.");
      }
      return run(service, identity, env.origin);
    },
  );
}
