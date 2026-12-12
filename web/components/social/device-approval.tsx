"use client";

import { useRef, useState } from "react";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useKalkiWallet } from "@/components/wallet/wallet-provider";
import { authorizeBrowserDevice } from "@/lib/social-signing/client";
import { localDevice } from "@/lib/publications/client";
import { publishingScopes, socialScopes } from "@/lib/social-signing/contracts";

export function DeviceApproval({ actor, engagement, close, resume, origin }: {
  actor: string; engagement: boolean; close: () => void; resume: () => Promise<void>; origin: () => HTMLElement | null;
}) {
  const wallet = useKalkiWallet();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  async function approve() {
    const { session, connection, mismatch } = wallet;
    if (!session || !connection || mismatch || running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      const { id, device } = await localDevice(actor);
      const requested = engagement ? socialScopes : publishingScopes;
      const scopes = [...new Set([...requested, ...(device?.scopes ?? [])])];
      await authorizeBrowserDevice(connection.api, session, {
        actor, deviceId: id, label: device?.label ?? "This browser", replaces: device?.id ?? null, scopes,
      });
      close();
      await resume();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The wallet did not approve this device.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !running.current) close(); }}>
      <AlertDialogContent onCloseAutoFocus={(event) => {
        event.preventDefault();
        const anchor = origin();
        if (anchor?.isConnected) anchor.focus();
      }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{engagement ? "Authorize social engagement on this browser" : "Authorize publishing on this browser"}</AlertDialogTitle>
          <AlertDialogDescription>
            {engagement
              ? "Approve seven days of permission to like and unlike posts, follow and unfollow profiles, repost or remove reposts, publish quotes, and use the existing publishing and profile actions."
              : "Approve seven days of permission to create, edit, and delete posts, publish replies, and update your profile. Previously approved permissions can be kept."}
            {" "}This key cannot spend funds. Any draft stays on this device if you decline.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="form-error">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{engagement ? "Cancel" : "Keep draft"}</AlertDialogCancel>
          {wallet.connection && !wallet.mismatch
            ? <Button disabled={busy} onClick={() => void approve()}>{busy ? "Waiting for wallet…" : "Approve in wallet"}</Button>
            : <Button onClick={(event) => {
              const source = origin() ?? event.currentTarget;
              close();
              wallet.showWallet(source);
            }}>Connect the signed-in wallet</Button>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
