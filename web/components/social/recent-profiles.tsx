"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { requestSocial } from "@/lib/social-signing/client";
import type { GraphProfile } from "@/lib/social-graph/contracts";
import { usePublicationAccount } from "./publication-account";
import { FollowControl } from "./engagement-control";

type Person = GraphProfile & { following: boolean };
export function RecentProfiles() {
  const { accountKey, revision, profile } = usePublicationAccount();
  const key = profile ? JSON.stringify([accountKey, revision, profile.id]) : null;
  const [snapshot, setSnapshot] = useState<{ key: string; items: Person[] }>();
  useEffect(() => {
    if (!key) return;
    let alive = true;
    void requestSocial<{ items: Person[] }>("profiles").then(({ items }) => {
      if (alive) setSnapshot({ key, items });
    }).catch(() => {});
    return () => { alive = false; };
  }, [key]);
  const items = snapshot?.key === key ? snapshot.items : null;
  return items?.length ? <ul>{items.map(({ id, handle, following }) => (
    <li key={id} className="action-row"><Link href={"/u/" + handle}>@{handle}</Link><FollowControl id={id} active={following} /></li>
  ))}</ul> : <p>{profile ? "No recent profiles to show." : "Sign in to find recent profiles."}</p>;
}
