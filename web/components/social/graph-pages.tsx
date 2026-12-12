"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ProfileAvatar } from "@/components/profile/profile-avatar";
import { Button } from "@/components/ui/button";
import { EmptyState, FeedSkeleton } from "@/components/shared/states";
import { requestSocial } from "@/lib/social-signing/client";
import type { BookmarkList, PreferenceList, ProfileList } from "@/lib/social-graph/contracts";
import { usePublicationAccount } from "./publication-account";
import { EngagementControl, FollowControl } from "./engagement-control";
import { PublicationCard } from "./publication-card";

export function GraphPage<T extends { id: string }>({ endpoint, empty, children }: {
  endpoint: string; empty: string; children: (item: T) => ReactNode;
}) {
  const { accountKey, revision } = usePublicationAccount();
  const [retry, setRetry] = useState(0);
  const scope = JSON.stringify([endpoint, accountKey, revision, retry]);
  const [data, setData] = useState<{ scope: string; items: T[]; cursor: string | null; failed: boolean }>();
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState("");
  const page = data?.scope === scope ? data : undefined;
  useEffect(() => {
    let current = true;
    void requestSocial<{ items: T[]; nextCursor: string | null }>(endpoint).then(({ items, nextCursor }) => {
      if (current) setData({ scope, items, cursor: nextCursor, failed: false });
    }, () => {
      if (current) setData({ scope, items: [], cursor: null, failed: true });
    });
    return () => { current = false; };
  }, [endpoint, scope]);
  async function loadMore() {
    if (!page?.cursor || busy) return;
    setBusy(true);
    setMoreError("");
    try {
      const next = await requestSocial<{ items: T[]; nextCursor: string | null }>(endpoint + "?cursor=" + encodeURIComponent(page.cursor));
      setData((previous) => {
        if (previous?.scope !== scope) return previous;
        const ids = new Set(previous.items.map(({ id }) => id));
        return { ...previous, items: [...previous.items, ...next.items.filter(({ id }) => !ids.has(id))], cursor: next.nextCursor };
      });
    } catch {
      setMoreError("The next page is unavailable.");
    } finally {
      setBusy(false);
    }
  }
  if (!page) return <FeedSkeleton />;
  if (page.failed) return <EmptyState title="This list is unavailable"><Button onClick={() => setRetry((value) => value + 1)}>Try again</Button></EmptyState>;
  if (!page.items.length) return <EmptyState title={empty} />;
  return (
    <>
      {page.items.map((item) => <div key={item.id}>{children(item)}</div>)}
      {moreError && <p role="alert">{moreError}</p>}
      {page.cursor && <Button disabled={busy} variant="outline" onClick={() => void loadMore()}>{busy ? "Loading…" : "Load more"}</Button>}
    </>
  );
}

export function ConnectionsList({ handle, direction }: { handle: string; direction: "followers" | "following" }) {
  const { profile } = usePublicationAccount();
  return <GraphPage<ProfileList["items"][number]> endpoint={"profiles/" + handle + "/" + direction}
    empty={direction === "followers" ? "No followers yet" : "No followed profiles yet"}>
    {(person) => (
      <div className="graph-person">
        <ProfileAvatar profile={{ handle: person.handle, displayName: person.displayName }} />
        <div><Link href={"/u/" + person.handle}><strong>{person.displayName}</strong> @{person.handle}</Link>
          {person.bio && <p>{Array.from(person.bio).slice(0, 120).join("")}</p>}
          {person.mutual && <small>Mutual follow</small>}
        </div>
        {profile?.id !== person.id && <FollowControl id={person.id} active={person.following} />}
      </div>
    )}
  </GraphPage>;
}

export function SavedPublications() {
  const { signedIn } = usePublicationAccount();
  if (!signedIn) return <EmptyState title="Sign in to see saved posts" />;
  return <GraphPage<BookmarkList["items"][number]> endpoint="bookmarks" empty="No saved posts">
    {({ id, at, publication }) => (
      <section>
        <p className="graph-saved">Saved <time dateTime={at}>{new Date(at).toLocaleDateString("en")}</time></p>
        {publication ? <PublicationCard publication={publication} /> :
          <div className="graph-person"><p>This saved publication is unavailable.</p>
            <EngagementControl id={id} active labels={["Save bookmark", "Remove bookmark"]} command={{ preference: "bookmarks" }} />
          </div>}
      </section>
    )}
  </GraphPage>;
}

export function PrivacyLists() {
  const { profile } = usePublicationAccount();
  return <section className="detail-panel">
    <h2>Privacy</h2>
    {!profile ? <p>Sign in with a public profile to manage blocks and mutes.</p> : (["blocks", "mutes"] as const).map((kind) => (
      <section key={kind} className="privacy-list">
        <h3>{kind === "blocks" ? "Blocked profiles" : "Muted profiles"}</h3>
        <GraphPage<PreferenceList["items"][number]> endpoint={"privacy/" + kind}
          empty={kind === "blocks" ? "No blocked profiles" : "No muted profiles"}>
          {(person) => <div className="graph-person">
            <ProfileAvatar profile={person} />
            <Link href={"/u/" + person.handle}><strong>{person.displayName}</strong> @{person.handle}</Link>
            <EngagementControl id={person.id} active labels={kind === "blocks" ? ["Block", "Unblock"] : ["Mute", "Unmute"]}
              command={{ preference: kind === "blocks" ? "privacy/blocks" : "privacy/mutes" }} />
          </div>}
        </GraphPage>
      </section>
    ))}
  </section>;
}
