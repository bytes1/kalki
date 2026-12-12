import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ThemeProvider } from "@/components/providers/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { WalletConnectDialog } from "@/components/wallet/wallet-connect-dialog";
import { WalletProvider } from "@/components/wallet/wallet-provider";
import { PublicationAccount } from "@/components/social/publication-account";
import { configuredNetwork } from "@/lib/env/server";
import "./globals.css";
import "./kalki.css";

export const metadata: Metadata = {
  title: { default: "Kalki", template: "%s · Kalki" },
  description: "A social space for people building and discovering on Cardano.",
  applicationName: "Kalki",
};

export const viewport: Viewport = { viewportFit: "cover" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="antialiased">
        <ThemeProvider>
          <WalletProvider scope={configuredNetwork()}>
            <PublicationAccount>{children}</PublicationAccount>
            <WalletConnectDialog />
          </WalletProvider>
          <Toaster position="bottom-right" />
        </ThemeProvider>
      </body>
    </html>
  );
}
