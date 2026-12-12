"use client";

import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useKalkiWallet } from "@/components/wallet/wallet-provider";
import { eventEnvelope } from "@/lib/social-signing/contracts";
import { requestSocial, SocialRequestFailure } from "@/lib/social-signing/client";
import { DeviceAuthorizationRequired, pendingPublication, submitPublication } from "@/lib/publications/client";
import type { EdgeAction } from "@/lib/social-graph/contracts";
import { DeviceApproval } from "./device-approval";
import { usePublicationAccount } from "./publication-account";

type Command = { enable: EdgeAction; disable: EdgeAction }
  | { preference: "bookmarks" | "privacy/blocks" | "privacy/mutes" };

export function FollowControl({ id, active, disabled }: { id: string; active: boolean; disabled?: boolean }) {
  return <EngagementControl id={id} active={active} disabled={disabled} labels={["Follow", "Unfollow"]}
    command={{ enable: "follow.create", disable: "follow.delete" }} />;
}

export function EngagementControl({ id, active, labels, command, children, count, disabled, confirm }: {
  id: string; active: boolean; labels: [string, string]; command: Command;
  children?: ReactNode; count?: number; disabled?: boolean; confirm?: ReactNode;
}) {
  const account = usePublicationAccount();
  const { session } = useKalkiWallet();
  const actor = account.profile?.id;
  const [override, setOverride] = useState<{ revision: number; active: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [approval, setApproval] = useState<boolean | null>(null);
  const [confirming, setConfirming] = useState(false);
  const running = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const shown = override?.revision === account.revision ? override.active : active;
  const countShown = count === undefined ? undefined : Math.max(0, count + Number(shown) - Number(active));
  const slot = "kalki:edge:" + actor + ":" + ("enable" in command ? command.enable : command.preference) + ":" + id;
  const recovering = "enable" in command && !busy && Boolean(actor && pendingPublication(slot));
  const name = recovering ? "Retry " + labels[0].toLowerCase() + " change" : labels[shown ? 1 : 0];

  async function run(next: boolean) {
    if (!session || !actor || running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    const retry = "enable" in command && Boolean(pendingPublication(slot));
    if (!retry) setOverride({ revision: account.revision, active: next });
    try {
      if ("enable" in command) {
        const action = next ? command.enable : command.disable;
        await submitPublication(slot, actor, action, async (device) => eventEnvelope.parse({
          version: 1, domain: "kalki.social.v1", environment: session.networkScope, actor, delegationId: device.id,
          seq: String(BigInt(device.lastSequence) + BigInt(1)), type: action,
          payload: action.startsWith("follow.") ? { targetProfileId: id } : { publicationId: id },
          clientCreatedAt: new Date().toISOString(),
        }));
      } else {
        await requestSocial(command.preference + "/" + id, undefined, next ? "PUT" : "DELETE");
      }
      account.changed();
    } catch (problem) {
      setOverride(null);
      if (problem instanceof DeviceAuthorizationRequired || (problem instanceof SocialRequestFailure && problem.code === "DEVICE_INACTIVE")) {
        setApproval(next);
      } else {
        setError(problem instanceof Error ? problem.message : "The interaction could not be saved.");
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return (
    <span className="engagement-control">
      <Button type="button" ref={button} variant={shown ? "secondary" : "ghost"} size="sm" aria-label={name} title={name}
        aria-pressed={shown} disabled={disabled || !actor || busy} onClick={() => {
          if (!shown && confirm) setConfirming(true);
          else void run(!shown);
        }}>
        {children ?? name}{countShown !== undefined && <span>{countShown.toLocaleString("en")}</span>}
      </Button>
      {confirming && <span className="engagement-confirm" role="group" aria-label="Confirm block">
        <span>{confirm}</span>
        <Button size="sm" variant="destructive" onClick={() => { setConfirming(false); void run(true); }}>Confirm block</Button>
        <Button size="sm" variant="outline" onClick={() => setConfirming(false)}>Cancel</Button>
      </span>}
      {error && <span role="alert" className="form-error">{error}</span>}
      {approval !== null && actor && <DeviceApproval actor={actor} engagement close={() => setApproval(null)}
        origin={() => button.current} resume={() => run(approval)} />}
    </span>
  );
}
