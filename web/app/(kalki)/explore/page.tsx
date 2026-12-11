import type { Metadata } from "next";
import { FileText, Hash, UserRoundPlus, UsersRound } from "lucide-react";
import { PageHeading } from "@/components/shared/page-heading";
import { SearchField } from "@/components/shared/search-field";

export const metadata: Metadata = { title: "Explore" };

const discovery = [
  { label: "Trending discussions", text: "No trending discussions yet.", icon: Hash },
  { label: "Discover profiles", text: "Public profiles will appear after account onboarding is available.", icon: UserRoundPlus },
  { label: "Discover communities", text: "No communities to discover yet.", icon: UsersRound },
  { label: "Recent publications", text: "No public posts yet.", icon: FileText },
];

export default function Explore() {
  return (
    <>
      <PageHeading title="Explore" description="Discover conversations, people, and communities." />
      <SearchField />
      <div className="discovery-grid">
        {discovery.map(({ label, text, icon: Icon }) => (
          <section key={label}>
            <span className="section-icon"><Icon size={19} aria-hidden="true" /></span>
            <h2>{label}</h2>
            <p>{text}</p>
          </section>
        ))}
      </div>
    </>
  );
}
