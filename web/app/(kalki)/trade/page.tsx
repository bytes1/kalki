import type { Metadata } from "next";
import { FinancePage } from "@/components/shared/finance-page";

export const metadata: Metadata = { title: "Trade" };

export default function Page() {
  return <FinancePage route="trade" />;
}
