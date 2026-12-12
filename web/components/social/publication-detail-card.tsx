"use client";

import { useEffect, useState } from "react";
import { requestSocial } from "@/lib/social-signing/client";
import type { PublicPublication } from "@/lib/publications/contracts";
import { usePublicationAccount } from "./publication-account";
import { PublicationCard } from "./publication-card";

export function PublicationDetailCard({ initial }: { initial: PublicPublication }) {
  const { accountKey, revision } = usePublicationAccount();
  const key = JSON.stringify([initial.id, accountKey, revision]);
  const [current, setCurrent] = useState<{ key: string; publication: PublicPublication | null }>();
  useEffect(() => {
    if (!accountKey && !revision) return;
    let active = true;
    void requestSocial<{ publication: PublicPublication }>("posts/" + initial.id).then(({ publication }) => {
      if (active) setCurrent({ key, publication });
    }, () => {
      if (active) setCurrent({ key, publication: null });
    });
    return () => { active = false; };
  }, [initial.id, accountKey, revision, key]);
  if (current?.key === key && !current.publication) return <p className="composer">This publication is unavailable.</p>;
  return <PublicationCard key={accountKey ?? "guest"} publication={current?.key === key && current.publication ? current.publication : initial} />;
}
