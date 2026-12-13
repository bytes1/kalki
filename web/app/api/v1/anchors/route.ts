import { getDatabase } from "@/db";
import { authJson } from "@/lib/auth/http";
import { createRuntimeAnchorService } from "@/lib/anchors/http";
import { socialError } from "@/lib/social-signing/http";

export async function GET() {
  try {
    if (!process.env.DATABASE_URL) return authJson({ batches: [] });
    const { service } = createRuntimeAnchorService(getDatabase());
    return authJson(await service.listBatches());
  } catch (error) {
    return socialError(error);
  }
}
