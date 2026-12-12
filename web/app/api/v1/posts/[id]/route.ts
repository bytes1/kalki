import { publicId } from "@/lib/social-signing/validation";
import { missingPublication, publicQuery } from "@/lib/publications/http";
import { findPublication } from "@/lib/publications/queries";
import { optionalViewer } from "@/lib/social-graph/http";

export function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return publicQuery(async (db) => {
    const id = publicId.safeParse((await params).id);
    if (!id.success) throw missingPublication();
    const publication = await findPublication(db, id.data, await optionalViewer(db));
    if (!publication) throw missingPublication();
    return { publication };
  });
}
