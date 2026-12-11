"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Challenge, WalletSession } from "@/lib/auth/contracts";
import { parseCardanoAddress, type CredentialType } from "@/lib/cardano/address";
import type { NetworkScope } from "@/lib/cardano/network";
import {
  discoverWallets, encodedWalletProof, openWallet, readWallet, readWalletBalance, walletErrorCode,
  walletFingerprint, type Cip30Wallet, type WalletBalance, type WalletOption, type WalletSnapshot,
} from "@/lib/cardano/browser-wallet";

type Connection = { provider: WalletOption; api: Cip30Wallet; snapshot: WalletSnapshot };
type WalletStage = "connecting" | "refreshing" | null;
type AuthStage = "challenge" | "signing" | "verifying" | "logout" | null;
class WalletNotice extends Error {}

async function requestAuth<T>(endpoint: string, body?: object): Promise<T> {
  let response: Response;
  try {
    response = await fetch("/api/auth/" + endpoint, {
      cache: "no-store", credentials: "same-origin",
      ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new WalletNotice("Kalki could not reach the sign-in service.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new WalletNotice(data?.error?.message ?? "Kalki could not complete the request.");
  return data as T;
}

function useWalletState(scope: NetworkScope) {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [providers, setProviders] = useState<WalletOption[] | null>(null);
  const [balance, setBalance] = useState<WalletBalance | null>(null);
  const [walletStage, setWalletStage] = useState<WalletStage>(null);
  const [authStage, setAuthStage] = useState<AuthStage>(null);
  const [session, setSession] = useState<WalletSession | null>(null);
  const [walletNotice, setWalletNotice] = useState("");
  const [authNotice, setAuthNotice] = useState("");
  const [open, setOpen] = useState(false);
  const active = useRef<Connection | null>(null);
  const origin = useRef<HTMLElement | null>(null);
  const walletOperation = useRef<WalletStage>(null);
  const authOperation = useRef<AuthStage>(null);
  const sessionEpoch = useRef(0);
  const knownSession = useRef<WalletSession | null>(null);
  const sessionRequest = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);

  const replaceConnection = useCallback((value: Connection | null) => {
    active.current = value;
    setConnection(value);
  }, []);

  const replaceSession = useCallback((value: WalletSession | null) => {
    knownSession.current = value;
    setSession(value);
  }, []);

  const restoreSession = useCallback(async () => {
    if (authOperation.current || sessionRequest.current) return;
    sessionRequest.current = true;
    const epoch = sessionEpoch.current;
    try {
      const { session: restored, status } = await requestAuth<{ session: WalletSession | null; status?: "ended" }>("session");
      if (sessionEpoch.current === epoch) {
        if ((knownSession.current && !restored) || status === "ended") {
          setAuthNotice("Your Kalki session expired or was signed out. Sign in again to continue.");
        }
        replaceSession(restored);
      }
    } catch {
      if (sessionEpoch.current === epoch) {
        replaceSession(null);
        setAuthNotice("Kalki could not verify your current session.");
      }
    } finally {
      sessionRequest.current = false;
    }
  }, [replaceSession]);

  useEffect(() => {
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("kalki-auth");
      channel.current.onmessage = () => { void restoreSession(); };
    }
    const focus = () => { void restoreSession(); };
    window.addEventListener("focus", focus);
    const timer = window.setInterval(focus, 60_000);
    queueMicrotask(focus);
    return () => {
      window.removeEventListener("focus", focus);
      window.clearInterval(timer);
      channel.current?.close();
      channel.current = null;
    };
  }, [restoreSession]);

  const discover = useCallback(async () => {
    setProviders(null);
    try {
      setProviders(await discoverWallets());
    } catch {
      setProviders([]);
      setWalletNotice("Kalki could not read installed wallet extensions.");
    }
  }, []);

  function showWallet(trigger: HTMLElement) {
    origin.current = trigger;
    setOpen(true);
    if (!active.current) void discover();
  }

  function restoreFocus() {
    if (origin.current?.isConnected) origin.current.focus();
    else document.getElementById("main-content")?.focus();
  }

  async function connect(provider: WalletOption) {
    if (walletOperation.current || authOperation.current) return;
    walletOperation.current = "connecting";
    setWalletStage("connecting");
    setWalletNotice("");
    setAuthNotice("");
    setBalance(null);
    replaceConnection(null);
    try {
      const api = await openWallet(provider.id);
      const snapshot = await readWallet(api);
      replaceConnection({ provider, api, snapshot });
      if (snapshot.networkId === 0) {
        try {
          const result = await readWalletBalance(api);
          if (walletFingerprint(await readWallet(api)) === walletFingerprint(snapshot)) setBalance(result);
        } catch {
          setWalletNotice("Balance is unavailable. Refresh it from your wallet.");
        }
      }
    } catch (error) {
      setWalletNotice(walletErrorCode(error) === -3
        ? "Wallet connection was declined."
        : "Kalki could not connect to this wallet. Unlock it and check CIP-30 support.");
    } finally {
      walletOperation.current = null;
      setWalletStage(null);
    }
  }

  const refresh = useCallback(async (withBalance = true) => {
    const current = active.current;
    if (!current || walletOperation.current || authOperation.current) return;
    walletOperation.current = "refreshing";
    if (withBalance) {
      setWalletStage("refreshing");
      setWalletNotice("");
    }
    try {
      const snapshot = await readWallet(current.api);
      const changed = walletFingerprint(snapshot) !== walletFingerprint(current.snapshot);
      if (changed) {
        replaceConnection({ ...current, snapshot });
        setBalance(null);
        setWalletNotice("Wallet account or network changed. Review the wallet details before signing in.");
      }
      if (withBalance && snapshot.networkId === 0) {
        try {
          const result = await readWalletBalance(current.api);
          if (walletFingerprint(await readWallet(current.api)) === walletFingerprint(snapshot)) setBalance(result);
          else setBalance(null);
        } catch {
          setBalance(null);
          setWalletNotice("Balance is unavailable. Refresh it from your wallet.");
        }
      }
    } catch (error) {
      setBalance(null);
      replaceConnection(null);
      setWalletNotice(walletErrorCode(error) === -4
        ? "The wallet account changed. Connect again."
        : "Wallet connection ended or stopped responding. Connect again.");
    } finally {
      walletOperation.current = null;
      if (withBalance) setWalletStage(null);
    }
  }, [replaceConnection]);

  const connected = connection !== null;
  useEffect(() => {
    if (!connected) return;
    const check = () => { if (!document.hidden) void refresh(false); };
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, 10_000);
    return () => {
      window.removeEventListener("focus", check);
      window.clearInterval(timer);
    };
  }, [connected, refresh]);

  async function signIn(kind: CredentialType) {
    const current = active.current;
    if (!current || walletOperation.current || authOperation.current || current.snapshot.networkId !== 0) return;
    authOperation.current = "challenge";
    sessionEpoch.current++;
    setAuthStage("challenge");
    setAuthNotice("");
    try {
      const snapshot = await readWallet(current.api);
      if (walletFingerprint(snapshot) !== walletFingerprint(current.snapshot)) {
        replaceConnection({ ...current, snapshot });
        setBalance(null);
        throw new WalletNotice("Wallet account or network changed. Review the new details before signing.");
      }
      const signer = kind === "stake" ? snapshot.rewards.find((item) => item.credentialHash) : snapshot.payment;
      if (!signer?.credentialHash) throw new WalletNotice("The selected address cannot sign for this account.");
      const { challenge } = await requestAuth<{ challenge: Challenge }>("challenge", { address: signer.address });
      if (challenge.address !== signer.address) throw new WalletNotice("Kalki received a challenge for a different address.");

      authOperation.current = "signing";
      setAuthStage("signing");
      const proof = await encodedWalletProof(current.api, signer, challenge.message);
      if (walletFingerprint(await readWallet(current.api)) !== walletFingerprint(snapshot)) {
        throw new WalletNotice("Wallet account or network changed during signing. Try again with the intended wallet.");
      }
      authOperation.current = "verifying";
      setAuthStage("verifying");
      const { session: authenticated } = await requestAuth<{ session: WalletSession }>("verify", {
        challengeId: challenge.id, signature: proof.signature, key: proof.key, walletProvider: current.provider.id,
      });
      replaceSession(authenticated);
      channel.current?.postMessage("session-changed");
      setAuthNotice("Signed in to Kalki.");
      setOpen(false);
    } catch (error) {
      const code = walletErrorCode(error);
      setAuthNotice(code === 3 ? "The wallet signature was declined."
        : code === 1 || code === 2 ? "This wallet cannot sign with the selected key. Try the payment key if available."
        : code === -4 ? "The wallet account changed. Reconnect before signing in."
        : error instanceof WalletNotice ? error.message : "Wallet sign-in failed. Try again.");
      if (code === -4) {
        replaceConnection(null);
        setBalance(null);
      }
    } finally {
      authOperation.current = null;
      setAuthStage(null);
    }
  }

  function disconnect() {
    if (walletOperation.current || authOperation.current) return;
    replaceConnection(null);
    setBalance(null);
    setWalletNotice("");
    setAuthNotice("");
    if (open) void discover();
  }

  async function logout() {
    if (authOperation.current) return;
    authOperation.current = "logout";
    sessionEpoch.current++;
    setAuthStage("logout");
    setAuthNotice("");
    try {
      await requestAuth("logout", {});
      replaceSession(null);
      channel.current?.postMessage("session-changed");
      setAuthNotice("Signed out of Kalki.");
    } catch (error) {
      setAuthNotice(error instanceof WalletNotice ? error.message : "Kalki could not sign out.");
    } finally {
      authOperation.current = null;
      setAuthStage(null);
    }
  }

  const verified = session ? parseCardanoAddress(session.verifiedAddress) : null;
  const mismatch = Boolean(session && connection && (
    connection.snapshot.networkId !== 0 || session.networkScope !== scope ||
    !verified?.credentialHash || ![connection.snapshot.payment, ...connection.snapshot.rewards].some(
      (item) => item.kind === verified.kind && item.credentialHash === verified.credentialHash,
    )
  ));

  return {
    scope, connection, providers, balance, walletStage, authStage, session, mismatch, walletNotice, authNotice,
    open, setOpen, showWallet, restoreFocus, discover, connect, refresh, disconnect, signIn, logout,
  };
}

const WalletContext = createContext<ReturnType<typeof useWalletState> | null>(null);

export function WalletProvider({ scope, children }: { scope: NetworkScope; children: ReactNode }) {
  return <WalletContext.Provider value={useWalletState(scope)}>{children}</WalletContext.Provider>;
}

export function useKalkiWallet() {
  const state = useContext(WalletContext);
  if (!state) throw new Error("Kalki wallet provider is missing");
  return state;
}
