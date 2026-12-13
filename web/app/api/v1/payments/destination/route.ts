import type { NextRequest } from "next/server";
import { ownDestination } from "@/lib/payments/destinations";
import { withPayments } from "@/lib/payments/http";

export function GET(request: NextRequest) { return withPayments(request, null, ownDestination); }
