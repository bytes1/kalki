import type { Metadata } from "next";
import { FinancePage } from "@/components/shared/finance-page";

export const metadata: Metadata = { title: "Predict" };

export default function Page() {
  return <FinancePage route="predict" />;
}
