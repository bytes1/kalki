"use client";

import { ErrorState } from "@/components/shared/states";

export default function ErrorBoundary({ reset }: { reset: () => void }) {
  return <ErrorState retry={reset} />;
}
