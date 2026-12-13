"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useKalkiWallet } from "@/components/wallet/wallet-provider";
import { requestSocial } from "@/lib/social-signing/client";
import type { PublicProfile } from "@/lib/social-signing/contracts";

const AccountContext = createContext<{
  signedIn: boolean;
  profile: PublicProfile | null | undefined;
  profileError: boolean;
  mediaEnabled: boolean;
  paymentsEnabled: boolean;
  revision: number;
  changed: () => void;
  accountKey: string | null;
}>({ signedIn: false, profile: null, profileError: false, mediaEnabled: false, paymentsEnabled: false, revision: 0, changed: () => {}, accountKey: null });

export function PublicationAccount({ children }: { children: ReactNode }) {
  const { session } = useKalkiWallet();
  const key = session && session.verifiedAddress + ":" + session.expiresAt;
  const [snapshot, setSnapshot] = useState<{ key: string; profile: PublicProfile | null; failed: boolean }>();
  const [mediaEnabled, setMediaEnabled] = useState(false);
  const [payments, setPayments] = useState<{ key: string; enabled: boolean }>();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!key) return;
    let current = true;
    void requestSocial<{ profile: PublicProfile | null }>("me/profile").then(({ profile }) => {
      if (current) setSnapshot({ key, profile, failed: false });
    }, () => {
      if (current) setSnapshot({ key, profile: null, failed: true });
    });
    void requestSocial<{ enabled: boolean }>("media/config").then(({ enabled }) => {
      if (current) setMediaEnabled(enabled);
    }).catch(() => {});
    void requestSocial<{ enabled: boolean }>("payments/config").then(({ enabled }) => {
      if (current) setPayments({ key, enabled });
    }).catch(() => {});
    return () => { current = false; };
  }, [key, revision]);

  return <AccountContext.Provider value={{
    signedIn: Boolean(key),
    accountKey: key || null,
    profile: snapshot?.key === key ? snapshot.profile : undefined,
    profileError: snapshot?.key === key && snapshot.failed,
    mediaEnabled, paymentsEnabled: payments?.key === key && payments.enabled, revision, changed: () => setRevision((current) => current + 1),
  }}>{children}</AccountContext.Provider>;
}

export function usePublicationAccount() { return useContext(AccountContext); }
