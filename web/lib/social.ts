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

export type Publication = {
  id: string;
  author: SocialProfile;
  published: { label: string; dateTime: string };
  text: string;
  media?: { src: string; alt: string; width: number; height: number };
};

type FutureFeedKind = "trade" | "position" | "market" | "payment" | "community" | "collectible";

export type FeedItem =
  | { kind: "publication"; publication: Publication }
  | { kind: FutureFeedKind; id: string };
