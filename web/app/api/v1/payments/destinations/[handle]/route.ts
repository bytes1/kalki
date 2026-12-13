import type { NextRequest } from "next/server";
import { recipientByHandle } from "@/lib/payments/destinations";
import { withPayments } from "@/lib/payments/http";

export function GET(request: NextRequest, { params }: { params: Promise<{ handle: string }> }) {
  return withPayments(request, null, async (db) => ({ recipient: await recipientByHandle(db, (await params).handle) }));
}
