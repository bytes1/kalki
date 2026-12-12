import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { PageHeading } from "@/components/shared/page-heading";
import { PublicationDetailCard } from "@/components/social/publication-detail-card";
import { PublicationList } from "@/components/social/publication-list";
import { PostComposer } from "@/components/social/post-composer";
import { maxThreadDepth } from "@/lib/publications/contracts";
import { publicationDatabase } from "@/lib/publications/http";
import { findPublication } from "@/lib/publications/queries";
import { publicId } from "@/lib/social-signing/validation";

const loadPublication = cache(async (id: string) => {
  if (!publicId.safeParse(id).success) return { publication: null, unavailable: false };
  try {
    return { publication: await findPublication(publicationDatabase(), id), unavailable: false };
  } catch {
    return { publication: null, unavailable: true };
  }
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { publication } = await loadPublication((await params).id);
  return { title: publication && !publication.deleted ? publication.author.displayName + " on Kalki" : "Publication" };
}

export default async function PostDetails({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { publication, unavailable } = await loadPublication(id);
  if (unavailable) return <><PageHeading title="Publication" /><p className="composer" role="status">Publications are temporarily unavailable. Reload the page to try again.</p></>;
  if (!publication) notFound();
  const parent = publication.parentId ? (await loadPublication(publication.parentId)).publication : null;

  return (
    <>
      <PageHeading title="Conversation" />
      {publication.parentId && (
        <section aria-label="Parent publication">
          {parent ? <PublicationDetailCard initial={parent} /> : <p className="composer">Parent publication is unavailable.</p>}
        </section>
      )}
      <PublicationDetailCard initial={publication} />
      {!publication.deleted && publication.depth < maxThreadDepth && <div id="reply"><PostComposer mode={{ action: "reply.create", parentId: id }} /></div>}
      <section id="replies" className="feed-panel" aria-label="Replies">
        <PublicationList endpoint={"posts/" + id + "/replies"} empty="No replies yet" />
      </section>
    </>
  );
}
