import type { NextRequest } from "next/server";
import { publicId } from "@/lib/social-signing/validation";
import { decodeCursor } from "@/lib/publications/cursor";
import { missingPublication, publicQuery } from "@/lib/publications/http";
import { publicationReplies } from "@/lib/publications/queries";
import { optionalViewer } from "@/lib/social-graph/http";

export function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return publicQuery(async (db) => {
    const id = publicId.safeParse((await params).id);
    if (!id.success) throw missingPublication();
    const result = await publicationReplies(db, id.data, decodeCursor(request.nextUrl.searchParams.get("cursor")), await optionalViewer(db));
    if (!result) throw missingPublication();
    return result;
  });
}
