import type { Metadata } from "next";
import { FinancePage } from "@/components/shared/finance-page";

export const metadata: Metadata = { title: "Leaderboard" };

export default function Page() {
  return <FinancePage route="leaderboard" />;
}
