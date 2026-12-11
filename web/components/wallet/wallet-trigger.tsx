"use client";

import { WalletCards } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { featureFlags } from "@/lib/features";
import { useKalkiWallet } from "./wallet-provider";

export function WalletTrigger({ className, compact = false }: { className?: string; compact?: boolean }) {
  const wallet = useKalkiWallet();
  if (wallet.session) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant={compact ? "ghost" : "outline"} size={compact ? "icon" : "default"}
            className={cn("wallet-trigger", className)} aria-label="Wallet account">
            <WalletCards size={17} aria-hidden="true" /><span className={compact ? "sr-only" : undefined}>Account</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem asChild><Link href="/wallet">Wallet details</Link></DropdownMenuItem>
          <DropdownMenuItem asChild><Link href="/profile">Profile</Link></DropdownMenuItem>
          {wallet.connection && (
            <DropdownMenuItem disabled={!!wallet.authStage || !!wallet.walletStage} onSelect={wallet.disconnect}>Disconnect wallet</DropdownMenuItem>
          )}
          <DropdownMenuItem disabled={!!wallet.authStage} onSelect={() => void wallet.logout()}>Sign out</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return (
    <Button variant={compact ? "ghost" : "outline"} size={compact ? "icon" : "default"}
      className={cn("wallet-trigger", className)} aria-label={wallet.connection ? "Wallet sign-in" : "Connect wallet"} aria-haspopup="dialog"
      disabled={!featureFlags.walletConnect}
      onClick={(event) => wallet.showWallet(event.currentTarget)}>
      <WalletCards size={17} aria-hidden="true" />
      <span className={compact ? "sr-only" : undefined}>{wallet.connection ? "Wallet sign-in" : "Connect wallet"}</span>
    </Button>
  );
}
