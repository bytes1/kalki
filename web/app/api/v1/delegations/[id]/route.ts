import type { NextRequest } from "next/server";
import { getDatabase } from "@/db";
import { authJson } from "@/lib/auth/http";
import { readAuthEnvironment } from "@/lib/env/server";
import { publicId } from "@/lib/social-signing/contracts";
import { socialError } from "@/lib/social-signing/http";
import { socialService, SocialFailure } from "@/lib/social-signing/service";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const id = publicId.safeParse((await params).id);
    const revocation = id.success && process.env.DATABASE_URL
      ? await socialService(getDatabase(), readAuthEnvironment()).publicRevocation(id.data)
      : null;
    if (!revocation) throw new SocialFailure(404, "REVOCATION_NOT_FOUND", "No public revocation record.");
    return authJson({ revocation });
  } catch (error) {
    return socialError(error);
  }
}
