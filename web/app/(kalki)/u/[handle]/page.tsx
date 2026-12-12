import { notFound, redirect } from "next/navigation";
import { ProfilePanel } from "@/components/profile/profile-panel";
import { getDatabase } from "@/db";
import { findPublicProfile } from "@/lib/social-signing/service";

const joined = new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" });

export default async function PublicProfile({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  if (!process.env.DATABASE_URL) notFound();
  const profile = await findPublicProfile(getDatabase(), handle);
  if (!profile) notFound();
  if (handle !== profile.handle) redirect("/u/" + profile.handle);
  const { displayName, bio, website, createdAt } = profile;

  return (
    <ProfilePanel showPublications profileId={profile.id} profile={{
      handle: profile.handle, displayName, bio, website,
      joined: { label: joined.format(new Date(createdAt)), dateTime: createdAt },
    }} />
  );
}
