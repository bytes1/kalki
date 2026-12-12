import { z } from "zod";
import { publicId } from "@/lib/social-signing/validation";

export const edgeActions = {
  publication: ["reaction.like", "reaction.unlike", "repost.create", "repost.delete"],
  profile: ["follow.create", "follow.delete"],
} as const;
export const graphScopes = [...edgeActions.publication, ...edgeActions.profile, "publication.quote"] as const;
export type EdgeAction = typeof edgeActions.publication[number] | typeof edgeActions.profile[number];
export const publicationTarget = z.strictObject({ publicationId: publicId });
export const followTarget = z.strictObject({ targetProfileId: publicId });

export type Engagement = {
  likes: number;
  reposts: number;
  quotes: number;
  viewer: { liked: boolean; reposted: boolean; bookmarked: boolean; followsAuthor: boolean } | null;
};
export type GraphProfile = { id: string; handle: string; displayName: string; bio: string };
export type ProfileGraph = {
  followers: number; following: number;
  viewer: { following: boolean; followsViewer: boolean; blocked: boolean; muted: boolean } | null;
};
export type ProfileList = { items: (GraphProfile & { at: string; following: boolean; mutual: boolean })[]; nextCursor: string | null };
export type PreferenceList = { items: (GraphProfile & { at: string })[]; nextCursor: string | null };
export type BookmarkList = { items: { id: string; at: string; publication: import("@/lib/publications/contracts").PublicPublication | null }[]; nextCursor: string | null };
