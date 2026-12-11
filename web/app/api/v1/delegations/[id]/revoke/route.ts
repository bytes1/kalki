import type { NextRequest } from "next/server";
import { publicId } from "@/lib/social-signing/contracts";
import { withSocialAccount } from "@/lib/social-signing/http";
import { SocialFailure } from "@/lib/social-signing/service";

export function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withSocialAccount(request, { action: "revoke", count: 24 }, async (service, identity) => {
    const checked = publicId.safeParse((await params).id);
    if (!checked.success) throw new SocialFailure(404, "DEVICE_NOT_FOUND", "No such authorized device.");
    return { device: await service.revoke(identity.userId, checked.data) };
  });
}
