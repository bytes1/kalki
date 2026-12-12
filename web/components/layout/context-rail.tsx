"use client";

import { ArrowUpRight, Compass, Hash, Radio, UserRoundPlus, UsersRound } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { SearchLink } from "@/components/shared/search-field";
import { networkLabel } from "@/lib/cardano/network";
import { useKalkiWallet } from "@/components/wallet/wallet-provider";
import { RecentProfiles } from "@/components/social/recent-profiles";

type ContextSection = { title: string; copy: string; icon: LucideIcon; href?: string };

const socialSections: ContextSection[] = [
  { title: "Trending discussions", copy: "Popular topics will appear here as public conversations grow.", icon: Hash },
  { title: "Recent profiles", copy: "", icon: UserRoundPlus },
  { title: "Discover communities", copy: "Find groups by interest when communities open.", icon: UsersRound, href: "/communities" },
];

const marketSection: ContextSection = {
  title: "Market discovery", copy: "Asset and market discovery is upcoming.", icon: Compass,
};

export function ContextRail() {
  const pathname = usePathname();
  const { scope } = useKalkiWallet();
  const isFinance = ["/trade", "/perpetuals", "/predict", "/leaderboard", "/wallet"].includes(pathname);
  const sections = isFinance ? [marketSection, socialSections[2]] : socialSections;

  return (
    <aside aria-label="Discovery and network" className="context-rail">
      <SearchLink />
      <div className="context-panel">
        {sections.map(({ title, copy, icon: Icon, href }) => (
          <section className="context-section" key={title}>
            <div className="context-title">
              <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
              <h2>{title}</h2>
              {href && (
                <Link href={href} aria-label={title} className="context-link">
                  <ArrowUpRight size={16} aria-hidden="true" />
                </Link>
              )}
            </div>
            {title === "Recent profiles" ? <RecentProfiles /> : <p>{copy}</p>}
          </section>
        ))}
      </div>
      <footer className="context-footer">
        <Radio size={15} aria-hidden="true" />
        <div><span>{networkLabel(scope)}</span><small>Configured network</small></div>
      </footer>
    </aside>
  );
}
