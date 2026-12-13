import "server-only";
import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import type { AuthDatabase } from "@/lib/auth/rate-limit";
import { readAuthEnvironment } from "@/lib/env/server";
import { SocialFailure } from "@/lib/social-signing/errors";
import { withSocialAccount } from "@/lib/social-signing/http";
import { loadProfileBlueprint } from "./blueprint";
import { blockfrostOnchain, onchainConfig } from "./provider";
import { onchainIdentityService, type OnchainIdentityActor } from "./service";

export function createRuntimeOnchainService(db: AuthDatabase) {
  const env = readAuthEnvironment();
  const cfg = onchainConfig();
  const blueprint = loadProfileBlueprint();
  return {
    env,
    service: onchainIdentityService(db, {
      origin: env.origin,
      confirmationDepth: cfg?.depth ?? 3,
      chain: cfg ? blockfrostOnchain(cfg.key) : null,
      blueprint,
    }),
  };
}

export function withOnchainAccount(
  request: NextRequest,
  action: string | null,
  requirePreprodProvider: boolean,
  run: (
    service: ReturnType<typeof onchainIdentityService>,
    identity: OnchainIdentityActor,
    origin: string,
  ) => Promise<object>,
) {
  return withSocialAccount(
    request,
    action ? { action: "onchain:" + action, count: action === "reconcile" ? 16 : 10 } : null,
    async (_social, identity) => {
      if (identity.networkScope !== "preprod") {
        throw new SocialFailure(503, "ONCHAIN_UNAVAILABLE", "CIP-68 on-chain profiles require Cardano Preprod.");
      }
      if (requirePreprodProvider) {
        const cfg = onchainConfig();
        const bp = loadProfileBlueprint();
        if (!bp) throw new SocialFailure(503, "BLUEPRINT_UNAVAILABLE", "Compiled CIP-68 validator blueprint is unavailable.");
        if (!cfg) throw new SocialFailure(503, "CHAIN_UNAVAILABLE", "Cardano Preprod provider is not configured.");
      }
      const { env, service } = createRuntimeOnchainService(getDatabase());
      return run(service, identity, env.origin);
    },
  );
}
