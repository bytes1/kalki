"use client";

import { useKalkiWallet } from "./wallet-provider";

export function ProfileAccountNotice() {
  const { session, mismatch } = useKalkiWallet();
  if (!session) return null;
  return (
    <div className="wallet-notice profile-account-notice" role="status">
      {mismatch ? "The connected wallet differs from this account." : "Your Kalki account is signed in."}
      {" "}Public profile setup is upcoming.
    </div>
  );
}
