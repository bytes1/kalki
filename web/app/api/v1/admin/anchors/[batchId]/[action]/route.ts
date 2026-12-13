import type { NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/auth/http";
import { bindBatchInput, reserveBatchInput, submittedBatchInput } from "@/lib/anchors/contracts";
import { withAnchorOperator } from "@/lib/anchors/http";
import { SocialFailure } from "@/lib/social-signing/errors";
import { publicId } from "@/lib/social-signing/validation";

const target = z.object({
  batchId: publicId,
  action: z.enum(["bind", "reserve", "submitted", "reconcile", "cancel"]),
});
const empty = z.strictObject({});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ batchId: string; action: string }> },
) {
  const parsed = target.safeParse(await params);
  const action = parsed.success ? parsed.data.action : "unknown";
  const needsProvider = action === "bind" || action === "reserve" || action === "reconcile";
  return withAnchorOperator(request, action, needsProvider, async (service, operator) => {
    if (!parsed.success) throw new SocialFailure(404, "INVALID_ACTION", "Unknown anchor action.");
    const { batchId } = parsed.data;
    if (action === "bind") return service.bindBatch(operator, batchId, await readJson(request, bindBatchInput, 16_384));
    if (action === "reserve") {
      const { witness } = await readJson(request, reserveBatchInput, 4500);
      return service.reserveBatch(operator, batchId, witness);
    }
    if (action === "submitted") {
      const { hash } = await readJson(request, submittedBatchInput, 256);
      return service.markBatchSubmitted(operator, batchId, hash);
    }
    await readJson(request, empty, 256);
    if (action === "reconcile") return service.reconcileBatch(operator, batchId, true);
    return service.cancelBatch(operator, batchId);
  });
}
