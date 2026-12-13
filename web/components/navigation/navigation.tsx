"use client";

import type { LucideIcon } from "lucide-react";
import {
  Bell, Bookmark, ChartNoAxesCombined,
  CircleGauge, Compass, Ellipsis, House, MessageCircle, Settings2, ShieldCheck, TrendingUp,
  Trophy, UserRound, UsersRound, Wallet,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { featureFlags, financeRoutes, type Feature } from "@/lib/features";

type NavItem = { label: string; href: string; icon: LucideIcon; feature?: Feature };

const sections: { title: string; items: NavItem[] }[] = [
  {
    title: "Social",
    items: [
      { label: "Home", href: "/", icon: House },
      { label: "Explore", href: "/explore", icon: Compass },
      { label: "Communities", href: "/communities", icon: UsersRound },
      { label: "Notifications", href: "/notifications", icon: Bell },
      { label: "Messages", href: "/messages", icon: MessageCircle },
      { label: "Bookmarks", href: "/bookmarks", icon: Bookmark },
      { label: "Profile", href: "/profile", icon: UserRound },
    ],
  },
  {
    title: "Finance",
    items: [
      { ...financeRoutes.trade, href: "/trade", icon: ChartNoAxesCombined },
      { ...financeRoutes.perpetuals, href: "/perpetuals", icon: TrendingUp },
      { ...financeRoutes.predict, href: "/predict", icon: CircleGauge },
      { ...financeRoutes.leaderboard, href: "/leaderboard", icon: Trophy },
    ],
  },
  {
    title: "Account",
    items: [
      { label: "Wallet", href: "/wallet", icon: Wallet },
      { label: "Proofs", href: "/proofs", icon: ShieldCheck },
      { label: "Settings", href: "/settings", icon: Settings2 },
    ],
  },
];

export function Navigation({ onNavigate, onMore }: { onNavigate?: () => void; onMore?: () => void }) {
  const pathname = usePathname();

  return (
    <nav aria-label="Main navigation" className="main-nav">
      {sections.map(({ title, items }) => (
        <div className="nav-section" key={title}>
          <h2 className="nav-heading">{title}</h2>
          {items.map(({ label, href, icon: Icon, feature }) => {
            const active = pathname === href || (href === "/profile" && pathname.startsWith("/u/"));
            const upcoming = feature !== undefined && !featureFlags[feature];
            return (
              <Link key={href} href={href} onClick={onNavigate} className="nav-item"
                aria-current={active ? "page" : undefined} aria-label={upcoming ? label + " Upcoming" : label}
                title={upcoming ? label + " (upcoming)" : label}>
                <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
                <span className="nav-label">{label}</span>
                {upcoming && <span className="nav-status" aria-label="Upcoming">Soon</span>}
              </Link>
            );
          })}
          {title === "Account" && onMore && (
            <button type="button" className="nav-item" onClick={onMore} aria-label="More" aria-haspopup="dialog">
              <Ellipsis size={18} aria-hidden="true" /><span className="nav-label">More</span>
            </button>
          )}
        </div>
      ))}
    </nav>
  );
}
