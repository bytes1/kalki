"use client";

import { UsersRound } from "lucide-react";
import { EmptyState } from "@/components/shared/states";
import { usePublicationAccount } from "./publication-account";
import { PublicationList } from "./publication-list";

export function FollowingFeed() {
  const { signedIn } = usePublicationAccount();
  return signedIn ? <PublicationList endpoint="feed/following" empty="No posts from people you follow" />
    : <EmptyState icon={UsersRound} title="No posts from people you follow" description="Sign in to see publications from profiles you follow." />;
}
