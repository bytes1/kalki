import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import { authJson, readJson, requireOrigin } from "@/lib/auth/http";
import { rateLimit } from "@/lib/auth/rate-limit";
import { merkleProofSchema } from "@/lib/anchors/contracts";
import { createRuntimeAnchorService } from "@/lib/anchors/http";
import { verifyMerkleProof } from "@/lib/anchors/merkle";
import { readAuthEnvironment } from "@/lib/env/server";
import { socialError } from "@/lib/social-signing/http";

export async function POST(request: NextRequest) {
  try {
    const config = readAuthEnvironment();
    requireOrigin(request, config);
    const proof = await readJson(request, merkleProofSchema, 32_768);
    if (!process.env.DATABASE_URL) {
      const local = verifyMerkleProof(proof);
      return authJson({
        mathValid: local.valid,
        canonicalMatchesEventId: local.canonicalMatchesEventId,
        computedLeafHash: local.computedLeafHash,
        computedRoot: local.computedRoot,
        onchainVerified: false,
        batchStatus: null,
        transactionHash: proof.transactionHash ?? null,
        error: local.error ?? "Database and Preprod provider are unavailable for on-chain lookup.",
      });
    }
    const db = getDatabase();
    await rateLimit(db, "anchor:verify-proof:" + proof.batchId, 30, 60);
    const { service } = createRuntimeAnchorService(db);
    return authJson(await service.verifySubmittedProof(proof));
  } catch (error) {
    return socialError(error);
  }
}
