import type { ReactNode } from "react";
import { ApplicationShell } from "@/components/layout/application-shell";

export default function KalkiLayout({ children }: { children: ReactNode }) {
  return <ApplicationShell>{children}</ApplicationShell>;
}
