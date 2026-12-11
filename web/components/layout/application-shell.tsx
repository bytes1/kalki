"use client";

import type { ReactNode } from "react";
import { Menu, PanelLeftClose, PanelLeftOpen, Plus, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useSyncExternalStore } from "react";
import { ContextRail } from "@/components/layout/context-rail";
import { MobileNavigation } from "@/components/navigation/mobile-nav";
import { Navigation } from "@/components/navigation/navigation";
import { Brand } from "@/components/shared/brand";
import { ThemeMenu } from "@/components/shared/theme-controls";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { WalletTrigger } from "@/components/wallet/wallet-trigger";

const compactQuery = "(max-width: 1120px)";
function subscribeToSize(callback: () => void) {
  const query = window.matchMedia(compactQuery);
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}

export function ApplicationShell({ children }: { children: ReactNode }) {
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean | null>(null);
  const drawerOrigin = useRef<HTMLElement | null>(null);
  const composeAfterDrawer = useRef(false);
  const compact = useSyncExternalStore(subscribeToSize, () => window.matchMedia(compactQuery).matches, () => false);
  const iconOnly = collapsed ?? compact;
  const router = useRouter();

  function openDrawer() {
    drawerOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDrawer(true);
  }

  function openComposer() {
    const composer = document.getElementById("composer-text");
    if (composer) {
      composer.focus();
      return;
    }
    router.push("/#composer");
  }

  return (
    <div className="app-shell" data-collapsed={collapsed ?? undefined}>
      <a href="#main-content" className="skip-link">Skip to content</a>
      <div className="mobile-header">
        <Button variant="ghost" size="icon" onClick={openDrawer} aria-label="Open navigation" aria-haspopup="dialog" aria-expanded={drawer}>
          <Menu size={22} aria-hidden="true" />
        </Button>
        <Brand />
        <Link href="/wallet" className="mobile-wallet" aria-label="Wallet"><Wallet size={21} aria-hidden="true" /></Link>
      </div>
      <aside className="desktop-nav" aria-label="Kalki">
        <div className="desktop-brand">
          <Brand />
          <Button className="collapse-nav" variant="ghost" size="icon" onClick={() => setCollapsed(!iconOnly)}
            aria-label={iconOnly ? "Expand sidebar" : "Collapse sidebar"} title={iconOnly ? "Expand sidebar" : "Collapse sidebar"}>
            {iconOnly ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
          </Button>
        </div>
        <Navigation onMore={openDrawer} />
        <Button className="new-post" onClick={openComposer} title="Create post" aria-label="Create post">
          <Plus size={19} aria-hidden="true" /><span>Create post</span>
        </Button>
        <div className="sidebar-footer">
          <WalletTrigger />
          <ThemeMenu />
        </div>
      </aside>
      <main id="main-content" className="main-content" tabIndex={-1}>{children}</main>
      <ContextRail />
      <MobileNavigation onCreate={openComposer} />
      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetContent side="left" className="navigation-drawer" onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (composeAfterDrawer.current) {
            composeAfterDrawer.current = false;
            openComposer();
          } else {
            drawerOrigin.current?.focus();
          }
        }}>
          <SheetHeader><SheetTitle>Menu</SheetTitle><SheetDescription className="sr-only">Navigate Kalki</SheetDescription></SheetHeader>
          <Navigation onNavigate={() => setDrawer(false)} />
          <div className="drawer-footer">
            <Button onClick={() => { composeAfterDrawer.current = true; setDrawer(false); }}><Plus size={17} aria-hidden="true" /> Create post</Button>
            <ThemeMenu />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
