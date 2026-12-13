import { ArrowUpRight, CalendarDays, FileText, Image as ImageIcon, Link2, MessageCircle, UserPlus } from "lucide-react";
import Image from "next/image";
import { ProfileAvatar } from "@/components/profile/profile-avatar";
import { EmptyState } from "@/components/shared/states";
import { ShareButton } from "@/components/shared/share-button";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FeedPublications } from "@/components/social/home-feed";
import { PublicationList } from "@/components/social/publication-list";
import { ProfileGraphControls } from "./profile-graph";
import { OnchainIdentityBadge } from "./onchain-identity-badge";
import { PaymentAction } from "@/components/wallet/payment-dialog";
import type { PublicOnchainIdentity } from "@/lib/onchain-identity/contracts";
import type { FeedItem, SocialProfile } from "@/lib/social";

const tabs = [
  { key: "posts", label: "Posts", icon: FileText, empty: "No publications yet" },
  { key: "replies", label: "Replies", icon: MessageCircle, empty: "No replies yet" },
  { key: "media", label: "Media", icon: ImageIcon, empty: "No media yet" },
  { key: "reposts", label: "Reposts", icon: MessageCircle, empty: "No reposts yet" },
] as const;

export function ProfilePanel({ profile, profileId, content, showPublications = false, onchainIdentity }: {
  profile?: SocialProfile;
  profileId?: string;
  content?: Partial<Record<(typeof tabs)[number]["key"], readonly FeedItem[]>>;
  showPublications?: boolean;
  onchainIdentity?: PublicOnchainIdentity | null;
}) {
  const website = profile?.website && URL.canParse(profile.website) ? new URL(profile.website) : null;
  const webLink = website && (website.protocol === "https:" || website.protocol === "http:") ? website : null;
  const Heading = profile ? "h1" : "h2";

  return (
    <>
      <div className="profile-cover">
        {profile?.cover && <Image src={profile.cover} alt="" fill sizes="(max-width: 800px) 100vw, 680px" />}
      </div>
      <section className="profile-summary" aria-label="Profile details">
        <div className="profile-controls">
          <ProfileAvatar profile={profile} className="profile-avatar-large" />
          {profile && (
            <div className="action-row">
              <ShareButton path={"/u/" + encodeURIComponent(profile.handle)} label="Share profile" iconOnly />
              <Button size="sm" variant="outline" disabled><MessageCircle aria-hidden="true" /> Message</Button>
              {!profileId && <Button size="sm" disabled><UserPlus aria-hidden="true" /> Follow</Button>}
            </div>
          )}
        </div>
        <Heading>{profile?.displayName ?? "Your profile"}</Heading>
        {profile ? <p className="profile-handle">@{profile.handle}</p> : <p>Sign in with your Cardano wallet to create a public profile.</p>}
        {profile?.bio && <p className="profile-bio">{profile.bio}</p>}
        {profile && (
          <>
            <div className="profile-metadata">
              {webLink && <a href={webLink.href} target="_blank" rel="noreferrer"><Link2 size={15} aria-hidden="true" />{webLink.hostname}<ArrowUpRight size={12} aria-hidden="true" /></a>}
              {profile.joined && <time dateTime={profile.joined.dateTime}><CalendarDays size={15} aria-hidden="true" /> Joined {profile.joined.label}</time>}
            </div>
            <div className="profile-metadata">
              {profile.following !== undefined && <span><strong>{profile.following}</strong> Following</span>}
              {profile.followers !== undefined && <span><strong>{profile.followers}</strong> Followers</span>}
            </div>
            <div className="action-row">
              <PaymentAction label="Send" target={{ handle: profile.handle }} ownerId={profileId} />
              <PaymentAction label="Tip Creator" target={{ handle: profile.handle, tip: true }} ownerId={profileId} />
            </div>
            {profileId && <OnchainIdentityBadge handle={profile.handle} initial={onchainIdentity} />}
            {profileId && <ProfileGraphControls id={profileId} handle={profile.handle} />}
          </>
        )}
      </section>
      <Tabs defaultValue="posts" className="feed-tabs">
        <TabsList className="feed-tabs-list" aria-label="Profile activity">
          {tabs.map(({ key, label }) => <TabsTrigger key={key} value={key}>{label}</TabsTrigger>)}
        </TabsList>
        {tabs.map(({ key, label, icon, empty }) => (
          <TabsContent key={key} value={key} className="feed-panel">
            {profile && showPublications ? (
              <PublicationList endpoint={"profiles/" + encodeURIComponent(profile.handle) + "/publications?list=" + key} empty={empty} />
            ) : content?.[key]?.some((item) => item.kind === "publication") ? (
              <FeedPublications items={content[key]} />
            ) : (
              <EmptyState icon={icon} title={empty} description={profile ? label + " from this profile will appear here." : "Your profile activity will appear here once an account is connected."} />
            )}
          </TabsContent>
        ))}
      </Tabs>
    </>
  );
}
