import type { Metadata } from "next";
import { FinancePage } from "@/components/shared/finance-page";

export const metadata: Metadata = { title: "Perpetuals" };

export default function Page() {
  return <FinancePage route="perpetuals" />;
}
