import { getDatabase } from "@/db";
import { getCurrentUser } from "@/lib/auth/current-user";
import { authJson } from "@/lib/auth/http";
import { createRuntimeAnchorService } from "@/lib/anchors/http";
import { socialError } from "@/lib/social-signing/http";

export async function GET() {
  try {
    if (!process.env.DATABASE_URL) {
      return authJson({
        authorized: false,
        providerReady: false,
        operatorConfigured: false,
        maxBatchSize: 100,
        metadataLabel: 4219707,
        unanchoredCount: null,
        activeBatch: null,
      });
    }
    const identity = await getCurrentUser().catch(() => null);
    const { service } = createRuntimeAnchorService(getDatabase());
    return authJson(await service.operatorStatus(identity));
  } catch (error) {
    return socialError(error);
  }
}
