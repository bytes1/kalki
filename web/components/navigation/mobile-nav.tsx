"use client";

import { Bell, Compass, House, Plus, UserRound } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const primary = [
  { label: "Home", href: "/", icon: House },
  { label: "Explore", href: "/explore", icon: Compass },
  { label: "Notifications", href: "/notifications", icon: Bell },
  { label: "Profile", href: "/profile", icon: UserRound },
];

export function MobileNavigation({ onCreate }: { onCreate: () => void }) {
  const pathname = usePathname();

  function navLink({ label, href, icon: Icon }: typeof primary[number]) {
    return (
      <Link href={href} key={href} aria-current={pathname === href ? "page" : undefined}>
        <Icon aria-hidden="true" size={20} strokeWidth={1.8} />
        <span>{label}</span>
      </Link>
    );
  }

  return (
    <nav aria-label="Mobile navigation" className="mobile-nav">
      {primary.slice(0, 2).map(navLink)}
      <button type="button" onClick={onCreate} className="mobile-create" aria-label="Create post">
        <span><Plus aria-hidden="true" size={20} strokeWidth={2.3} /></span>
      </button>
      {primary.slice(2).map(navLink)}
    </nav>
  );
}
