import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ConnectionsList } from "@/components/social/graph-pages";
import { PageHeading } from "@/components/shared/page-heading";
import { getDatabase } from "@/db";
import { findPublicProfile } from "@/lib/social-signing/service";
import { handleFormat, normalizeHandle } from "@/lib/social-signing/contracts";

export default async function Connections({ params }: { params: Promise<{ handle: string; connections: string }> }) {
  const { handle, connections } = await params;
  const normalized = handleFormat.safeParse(normalizeHandle(handle));
  if (!normalized.success || (connections !== "followers" && connections !== "following")) notFound();
  if (process.env.DATABASE_URL && !await findPublicProfile(getDatabase(), normalized.data)) notFound();
  if (handle !== normalized.data) redirect("/u/" + normalized.data + "/" + connections);
  return (
    <>
      <PageHeading title={connections === "followers" ? "Followers" : "Following"}>
        <Link href={"/u/" + normalized.data}>@{normalized.data}</Link>
      </PageHeading>
      <section className="feed-panel"><ConnectionsList handle={normalized.data} direction={connections} /></section>
    </>
  );
}
