export const featureFlags = {
  socialShell: true,
  navigation: true,
  themes: true,
  publicPages: true,
  localComposer: true,
  walletConnect: true,
  walletAuth: true,
  authSessions: true,
  walletBalance: true,
  accountFoundation: true,
  publicProfileCreation: true,
  delegatedSessionKeys: true,
  publications: true,
  publicationEditing: true,
  publicationDeletion: true,
  publicationReplies: true,
  publicationThreads: true,
  chronologicalFeed: true,
  profilePublicationLists: true,
  signedEventIngestion: true,
  contentWarnings: true,
  imageAltText: true,
  socialGraph: true,
  publicationLikes: true,
  follows: true,
  reposts: true,
  quotes: true,
  bookmarks: true,
  profileBlocks: true,
  profileMutes: true,
  followingFeed: true,
  smartAccounts: false,
  socialLogin: false,
  payments: false,
  tipping: false,
  spotTrading: false,
  memecoinTrading: false,
  perpetuals: false,
  predictions: false,
  leaderboards: false,
} as const;

export type Feature = keyof typeof featureFlags;

export const financeRoutes = {
  trade: {
    label: "Trade",
    feature: "spotTrading",
    description: "Token discovery and user-signed spot orders will appear here once a venue is supported.",
  },
  perpetuals: {
    label: "Perpetuals",
    feature: "perpetuals",
    description: "Perpetual markets are unavailable while venue support and risk controls are evaluated.",
  },
  predict: {
    label: "Predict",
    feature: "predictions",
    description: "Prediction markets and outcome positions will appear here when testnet markets are available.",
  },
  leaderboard: {
    label: "Leaderboard",
    feature: "leaderboards",
    description: "Rankings will appear when verified trading activity is available.",
  },
} as const satisfies Record<string, { label: string; feature: Feature; description: string }>;

export type FinanceRoute = keyof typeof financeRoutes;
