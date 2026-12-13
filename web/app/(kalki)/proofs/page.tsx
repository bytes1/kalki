import type { Metadata } from "next";
import { getDatabase } from "@/db";
import { ProofsExplorer } from "@/components/anchors/proofs-explorer";
import { createRuntimeAnchorService } from "@/lib/anchors/http";

export const metadata: Metadata = { title: "Event Anchors & Proofs" };

export default async function ProofsPage() {
  let batches: Awaited<ReturnType<ReturnType<typeof createRuntimeAnchorService>["service"]["listBatches"]>>["batches"] = [];
  if (process.env.DATABASE_URL) {
    try {
      batches = (await createRuntimeAnchorService(getDatabase()).service.listBatches()).batches;
    } catch {
      batches = [];
    }
  }
  return <ProofsExplorer initialBatches={batches} />;
}
