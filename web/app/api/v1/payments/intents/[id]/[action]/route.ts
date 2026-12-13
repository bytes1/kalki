import type { NextRequest } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/auth/http";
import { bindInput, txHash } from "@/lib/payments/contracts";
import { withPayments } from "@/lib/payments/http";
import { SocialFailure } from "@/lib/social-signing/errors";
import { publicId } from "@/lib/social-signing/validation";

const target = z.object({ id: publicId, action: z.enum(["bind", "approval", "reserve", "submitted", "reconcile", "cancel"]) });
const empty = z.strictObject({});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; action: string }> }) {
  const parsed = target.safeParse(await params);
  return withPayments(request, parsed.success ? parsed.data.action : "unknown", async (_db, owner, service) => {
    if (!parsed.success) throw new SocialFailure(404, "INVALID_ACTION", "Unknown payment action.");
    const { id, action } = parsed.data;
    if (action === "bind") return service.bind(owner.userId, id, await readJson(request, bindInput, 16_384));
    if (action === "reserve") {
      const { witness } = await readJson(request, z.strictObject({ witness: z.string().max(4096).regex(/^(?:[0-9a-f]{2})+$/i) }), 4500);
      return service.reserveSubmission(owner.userId, id, witness);
    }
    if (action === "submitted") {
      const { hash } = await readJson(request, z.strictObject({ hash: txHash }), 256);
      return service.submittedHash(owner.userId, id, hash);
    }
    await readJson(request, empty, 256);
    return service[action](owner.userId, id);
  });
}
