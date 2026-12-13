import type { NextRequest } from "next/server";
import { publicId } from "@/lib/social-signing/validation";
import { withPayments } from "@/lib/payments/http";
import { SocialFailure } from "@/lib/social-signing/errors";

export function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withPayments(request, null, async (_db, owner, service) => {
    const id = publicId.safeParse((await params).id);
    if (!id.success) throw new SocialFailure(404, "PAYMENT_NOT_FOUND", "No such Kalki payment.");
    return service.read(owner.userId, id.data);
  });
}
