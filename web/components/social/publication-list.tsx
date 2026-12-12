"use client";

import { useEffect, useState } from "react";
import { Layers3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, FeedSkeleton } from "@/components/shared/states";
import { requestSocial } from "@/lib/social-signing/client";
import type { PublicationPage } from "@/lib/publications/contracts";
import { usePublicationAccount } from "./publication-account";
import { PublicationCard } from "./publication-card";

export function PublicationList({ endpoint, empty }: { endpoint: string; empty: string }) {
  const { revision, accountKey } = usePublicationAccount();
  const [retry, setRetry] = useState(0);
  const key = JSON.stringify([endpoint, accountKey, revision, retry]);
  const [result, setResult] = useState<{ key: string; page: PublicationPage | null }>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const current = result?.key === key ? result : null;
  useEffect(() => {
    let alive = true;
    void requestSocial<PublicationPage>(endpoint).then((page) => {
      if (alive) setResult({ key, page });
    }, () => {
      if (alive) setResult({ key, page: null });
    });
    return () => { alive = false; };
  }, [endpoint, key]);

  async function loadMore() {
    if (!current?.page?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const next = await requestSocial<PublicationPage>(endpoint + (endpoint.includes("?") ? "&" : "?") +
        "cursor=" + encodeURIComponent(current.page.nextCursor));
      setResult((existing) => {
        if (!existing?.page || existing.key !== key) return existing;
        const ids = new Set(existing.page.items.map(({ activity, id }) => activity?.id ?? id));
        return { key, page: { items: [...existing.page.items, ...next.items.filter(({ activity, id }) => !ids.has(activity?.id ?? id))], nextCursor: next.nextCursor } };
      });
    } catch {
      setError("More publications could not be loaded.");
    } finally {
      setLoadingMore(false);
    }
  }

  if (!current) return <FeedSkeleton />;
  if (!current.page) return (
    <EmptyState icon={Layers3} title="Publications are temporarily unavailable">
      <Button variant="outline" onClick={() => setRetry((value) => value + 1)}>Try again</Button>
    </EmptyState>
  );
  if (!current.page.items.length) return <EmptyState icon={Layers3} title={empty} />;
  return (
    <>
      {current.page.items.map((publication) => <PublicationCard key={publication.activity?.id ?? publication.id} publication={publication} />)}
      {error && <p className="form-error" role="alert">{error}</p>}
      {current.page.nextCursor && (
        <Button className="publication-more" variant="outline" disabled={loadingMore} onClick={() => void loadMore()}>
          {loadingMore ? "Loading…" : error ? "Retry loading more" : "Load more"}
        </Button>
      )}
    </>
  );
}
