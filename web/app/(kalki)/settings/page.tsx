import type { Metadata } from "next";
import { Accessibility, Bell, Paintbrush, ShieldCheck, UserRound, Wallet } from "lucide-react";
import { PageHeading } from "@/components/shared/page-heading";
import { ThemeSettings } from "@/components/shared/theme-controls";
import { PrivacyLists } from "@/components/social/graph-pages";

export const metadata: Metadata = { title: "Settings" };

const preferences = [
  { title: "Account", text: "Connected identities and account management", icon: UserRound },
  { title: "Profile", text: "Display name, biography, and profile visibility", icon: UserRound },
  { title: "Notifications", text: "Activity and delivery preferences", icon: Bell },
  { title: "Security", text: "Sessions and account security", icon: ShieldCheck },
  { title: "Wallet preferences", text: "Wallet and network preferences", icon: Wallet },
];

export default function Settings() {
  return (
    <>
      <PageHeading title="Settings" description="Customize Kalki on this device." />
      <div className="detail-stack settings-stack">
        <section className="detail-panel">
          <div className="detail-heading"><span className="section-icon"><Paintbrush size={18} aria-hidden="true" /></span><div><h2>Appearance</h2><p>Choose a color theme.</p></div></div>
          <ThemeSettings />
        </section>
        <section className="detail-panel">
          <div className="detail-heading"><span className="section-icon"><Accessibility size={18} aria-hidden="true" /></span><div><h2>Accessibility</h2><p>Kalki follows your device’s reduced-motion preference.</p></div></div>
        </section>
        <PrivacyLists />
        <div className="preferences-list">
          {preferences.map(({ title, text, icon: Icon }) => (
            <section key={title}>
              <Icon size={17} aria-hidden="true" /><div><h2>{title}</h2><p>{text}</p></div><span>Unavailable</span>
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
