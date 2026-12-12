"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { usePublicationAccount } from "@/components/social/publication-account";
import { EngagementControl, FollowControl } from "@/components/social/engagement-control";
import { requestSocial } from "@/lib/social-signing/client";
import type { ProfileGraph } from "@/lib/social-graph/contracts";

export function ProfileGraphControls({ id, handle }: { id: string; handle: string }) {
  const { profile, accountKey, revision } = usePublicationAccount();
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([id, accountKey, revision, attempt]);
  const [current, setCurrent] = useState<{ key: string; graph: ProfileGraph | null }>();
  const graph = current?.key === key ? current.graph : undefined;
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    let alive = true;
    void requestSocial<{ graph: ProfileGraph }>("profiles/" + handle + "/graph").then(({ graph }) => {
      if (alive) setCurrent({ key, graph });
    }, () => {
      if (alive) setCurrent({ key, graph: null });
    });
    return () => { alive = false; };
  }, [handle, key]);

  if (graph === undefined) return <p role="status">Loading connections…</p>;
  if (graph === null) return <Button variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}>Retry connections</Button>;
  return (
    <div className="profile-graph">
      <nav className="action-row" aria-label="Profile connections">
        <Link href={"/u/" + handle + "/followers"}><strong>{graph.followers}</strong> Followers</Link>
        <Link href={"/u/" + handle + "/following"}><strong>{graph.following}</strong> Following</Link>
        {graph.viewer?.following && graph.viewer.followsViewer && <small>Mutual follow</small>}
      </nav>
      {profile && id !== profile.id && (
        <div className="action-row">
          <FollowControl id={id} active={Boolean(graph.viewer?.following)} disabled={Boolean(graph.viewer?.blocked && !graph.viewer.following)} />
          <Button type="button" size="sm" variant="outline" aria-expanded={menu} onClick={() => setMenu((value) => !value)}>Profile actions</Button>
          {menu && <div className="action-row" aria-label="Profile privacy actions">
            <EngagementControl id={id} active={Boolean(graph.viewer?.muted)} labels={["Mute", "Unmute"]} command={{ preference: "privacy/mutes" }} />
            <EngagementControl id={id} active={Boolean(graph.viewer?.blocked)} labels={["Block", "Unblock"]} command={{ preference: "privacy/blocks" }}
              confirm="Blocking prevents new social interactions in both directions and hides this profile in your feeds. Independent Cardano transfers remain possible." />
            <Button size="sm" variant="ghost" disabled>Report</Button>
          </div>}
        </div>
      )}
    </div>
  );
}
