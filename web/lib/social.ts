export type SocialProfile = {
  handle: string;
  displayName: string;
  avatar?: string;
  cover?: string;
  bio?: string;
  website?: string;
  joined?: { label: string; dateTime: string };
  followers?: number;
  following?: number;
};

export type Publication = import("@/lib/publications/contracts").PublicPublication;

type FutureFeedKind = "trade" | "position" | "market" | "payment" | "community" | "collectible";

export type FeedItem =
  | { kind: "publication"; publication: Publication }
  | { kind: FutureFeedKind; id: string };
