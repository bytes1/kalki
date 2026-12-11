import type { Metadata } from "next";
import { ProfileSettings } from "@/components/profile/profile-settings";
import { PageHeading } from "@/components/shared/page-heading";
import { WalletTrigger } from "@/components/wallet/wallet-trigger";
import { ProfileAccountNotice } from "@/components/wallet/profile-account-notice";

export const metadata: Metadata = { title: "Profile" };

export default function Profile() {
  return (
    <>
      <PageHeading title="Profile"><WalletTrigger /></PageHeading>
      <ProfileAccountNotice />
      <ProfileSettings />
    </>
  );
}
