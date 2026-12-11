"use client";

import { ChevronRight, WalletCards } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { networkLabel } from "@/lib/cardano/network";
import { WalletAuthControls, WalletNotices } from "./wallet-auth-controls";
import { useKalkiWallet } from "./wallet-provider";

export function WalletConnectDialog() {
  const wallet = useKalkiWallet();

  return (
    <Sheet open={wallet.open} onOpenChange={wallet.setOpen}>
      <SheetContent className="wallet-sheet" onCloseAutoFocus={(event) => {
        event.preventDefault();
        wallet.restoreFocus();
      }}>
        <SheetHeader>
          <SheetTitle>Connect wallet</SheetTitle>
          <SheetDescription>Choose a Cardano browser wallet to connect to Kalki.</SheetDescription>
        </SheetHeader>
        <div className="wallet-sheet-body">
          <p className="badge-upcoming">Configured network · {networkLabel(wallet.scope)}</p>
          <p>Wallet connection lets Kalki read public addresses and balances. You can sign in separately.</p>
          {wallet.connection ? (
            <>
              <div className="wallet-connected-summary">
                <WalletCards size={20} aria-hidden="true" />
                <div><strong>{wallet.connection.provider.name}</strong>
                  <span>{wallet.connection.snapshot.networkId === 0 ? "Testnet wallet connected" : "Mainnet wallet connected"}</span>
                </div>
              </div>
              <WalletAuthControls />
              <Button variant="outline" disabled={!!wallet.authStage || !!wallet.walletStage} onClick={wallet.disconnect}>Disconnect wallet</Button>
            </>
          ) : (
            <div className="wallet-discovery" aria-label="Available wallets">
              {wallet.providers === null && <p role="status">Looking for wallet extensions…</p>}
              {wallet.providers?.length === 0 && <p>No compatible wallet extensions detected.</p>}
              {wallet.walletStage === "connecting" && <p role="status">Waiting for connection approval…</p>}
              {wallet.providers?.map((provider) => (
                <Button key={provider.id} variant="outline" disabled={!!wallet.walletStage}
                  onClick={() => void wallet.connect(provider)}>
                  <WalletCards size={17} aria-hidden="true" />{provider.name}<ChevronRight size={15} aria-hidden="true" />
                </Button>
              ))}
              <Button variant="ghost" disabled={!!wallet.walletStage} onClick={() => void wallet.discover()}>Refresh wallet list</Button>
            </div>
          )}
          <WalletNotices />
        </div>
      </SheetContent>
    </Sheet>
  );
}
