import { WalletCards } from "lucide-react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function WalletTrigger({ className }: { className?: string }) {
  return (
    <Link href="/wallet" className={cn(buttonVariants({ variant: "outline" }), "wallet-trigger", className)} aria-label="Connect wallet">
      <WalletCards size={17} aria-hidden="true" />
      <span>Connect wallet</span>
    </Link>
  );
}
