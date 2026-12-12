"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ImagePlus, X } from "lucide-react";
import { ProfileAvatar } from "@/components/profile/profile-avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useKalkiWallet } from "@/components/wallet/wallet-provider";
import { requestSocial, SocialRequestFailure } from "@/lib/social-signing/client";
import { eventEnvelope, type PublicProfile } from "@/lib/social-signing/contracts";
import { safeText } from "@/lib/social-signing/validation";
import {
  altLimit, attachmentLimit, codePoints, imageTypes, maxImageBytes, publicationBody, publicationLimit, warningLimit,
  type PublicPublication, type PublicationAction, type ReadyMedia,
} from "@/lib/publications/contracts";
import { DeviceAuthorizationRequired, pendingPublication, submitPublication, uploadImage } from "@/lib/publications/client";
import { usePublicationAccount } from "./publication-account";
import { DeviceApproval } from "./device-approval";

export type ComposerMode =
  | { action: "publication.create" }
  | { action: "reply.create"; parentId: string }
  | { action: "publication.quote"; quotedId: string }
  | { action: "publication.edit" | "publication.delete"; publication: PublicPublication };

const labels: Record<PublicationAction | "publication.quote", { title: string; submit: string }> = {
  "publication.create": { title: "Create a post", submit: "Publish" },
  "reply.create": { title: "Write a reply", submit: "Publish reply" },
  "publication.quote": { title: "Quote publication", submit: "Publish quote" },
  "publication.edit": { title: "Edit publication", submit: "Sign and save edit" },
  "publication.delete": { title: "Delete publication", submit: "Sign and delete" },
};

type ImageDraft = { preview: string; altText: string; file?: File; ready?: ReadyMedia };
type Draft = { content: string; warning: string };

function readDraft(slot: string, fallback: Draft): Draft {
  try {
    const data = JSON.parse(localStorage.getItem(slot) ?? "null");
    return data && typeof data.content === "string" && typeof data.warning === "string" ? data : fallback;
  } catch {
    return fallback;
  }
}

export function SignedComposer({ profile, mode, onDone }: { profile: PublicProfile; mode: ComposerMode; onDone?: () => void }) {
  const router = useRouter();
  const wallet = useKalkiWallet();
  const account = usePublicationAccount();
  const domId = useId();
  const topLevel = mode.action === "publication.create";
  const deleting = mode.action === "publication.delete";
  const original = "publication" in mode ? mode.publication : null;
  const target = original?.id ?? ("parentId" in mode ? mode.parentId : "quotedId" in mode ? mode.quotedId : "home");
  const slot = "kalki:draft:" + profile.id + ":" + mode.action + ":" + target;
  const signedSlot = slot + ":signed";
  const [draft, setDraft] = useState(() => readDraft(slot, { content: original?.text ?? "", warning: original?.contentWarning ?? "" }));
  const [images, setImages] = useState<ImageDraft[]>(() => original?.media.map((image) => ({
    altText: image.altText, preview: "/api/v1/media/" + image.mediaId, ready: image,
  })) ?? []);
  const [expectedVersion, setVersion] = useState(original?.version);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [authorize, setAuthorize] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState(() => Boolean(pendingPublication(signedSlot)));
  const [progress, setProgress] = useState<number | null>(null);
  const previewUrls = useRef(new Set<string>());
  const operation = useRef(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const { title, submit } = labels[mode.action];

  useEffect(() => {
    const urls = previewUrls.current;
    if (topLevel && window.location.hash === "#composer") textarea.current?.focus();
    return () => { urls.forEach((url) => URL.revokeObjectURL(url)); };
  }, [topLevel]);

  function writeDraft(next: Draft) {
    setDraft(next);
    try { localStorage.setItem(slot, JSON.stringify(next)); } catch {}
  }

  function selectFiles(files: FileList | null) {
    if (!files?.length) return;
    if (images.length + files.length > attachmentLimit) {
      setError("Choose up to four images per publication.");
      return;
    }
    const chosen = Array.from(files);
    if (chosen.some((file) => !imageTypes.some((mime) => mime === file.type) || !file.size || file.size > maxImageBytes)) {
      setError("Choose a JPEG, PNG, or WebP image up to 4 MiB.");
      return;
    }
    const next = chosen.map((file) => {
      const preview = URL.createObjectURL(file);
      previewUrls.current.add(preview);
      return { preview, file, altText: "" };
    });
    setError("");
    setImages([...images, ...next]);
  }

  function adjustImage(index: number, direction: number) {
    const next = [...images];
    const [item] = next.splice(index, 1);
    next.splice(index + direction, 0, item);
    setImages(next);
  }

  function removeImage(index: number) {
    const image = images[index];
    if (previewUrls.current.delete(image.preview)) URL.revokeObjectURL(image.preview);
    setImages(images.filter((_, position) => position !== index));
  }

  async function publish() {
    if (operation.current || !wallet.session) return;
    operation.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    setConflict(false);
    try {
      // Validate the draft before requesting a wallet signature or uploading any bytes.
      if (!pendingPublication(signedSlot) && !deleting) {
        if ((!draft.content.trim() && !images.length) || !safeText(draft.content) || !safeText(draft.warning) ||
          codePoints(draft.content) > publicationLimit || codePoints(draft.warning) > warningLimit) {
          throw new Error("Enter valid text or add an image within the publication limits.");
        }
        if (images.some(({ altText }) => !altText.trim() || !safeText(altText) || codePoints(altText) > altLimit)) {
          throw new Error("Describe every image in 1–500 characters.");
        }
        if (images.some(({ ready }) => !ready) && (!account.mediaEnabled || !consent)) {
          throw new Error("Confirm public IPFS storage before uploading your images.");
        }
      }
      const session = wallet.session;
      await submitPublication(signedSlot, profile.id, mode.action, async (delegation) => {
        const base = {
          version: 1, domain: "kalki.social.v1", environment: session.networkScope, actor: profile.id,
          delegationId: delegation.id, seq: String(BigInt(delegation.lastSequence) + BigInt(1)),
          clientCreatedAt: new Date().toISOString(), type: mode.action,
        };
        if (deleting) return eventEnvelope.parse({ ...base, payload: { publicationId: target, expectedVersion } });
        const attachments = [];
        for (const [position, image] of images.entries()) {
          const ready = image.ready ?? await uploadImage(image.file!, profile.id, setProgress);
          if (!image.ready) {
            setImages((current) => current.map((item, index) => index === position ? { ...item, ready } : item));
          }
          attachments.push({ mediaId: ready.mediaId, cid: ready.cid, position, altText: image.altText.trim() });
        }
        const body = publicationBody.parse({ content: draft.content, contentWarning: draft.warning.trim() || null, attachments });
        const publicationId = original?.id ?? crypto.randomUUID();
        const relationship = "parentId" in mode ? { parentPublicationId: mode.parentId }
          : "quotedId" in mode ? { quotedPublicationId: mode.quotedId } : {};
        const edit = mode.action === "publication.edit" ? { expectedVersion } : {};
        return eventEnvelope.parse({ ...base, payload: { ...body, publicationId, ...relationship, ...edit } });
      });
      setDraft({ content: "", warning: "" });
      try { localStorage.removeItem(slot); } catch {}
      previewUrls.current.forEach((url) => URL.revokeObjectURL(url));
      previewUrls.current.clear();
      setImages([]);
      setConsent(false);
      setStatus(deleting ? "Publication deleted." : mode.action === "publication.edit" ? "Publication updated." : "Publication accepted.");
      account.changed();
      if (!topLevel) router.refresh();
      onDone?.();
    } catch (problem) {
      if (problem instanceof DeviceAuthorizationRequired || (problem instanceof SocialRequestFailure && problem.code === "DEVICE_INACTIVE")) {
        setAuthorize(true);
      } else {
        setError(problem instanceof Error ? problem.message : "Kalki could not submit this publication.");
        setConflict(problem instanceof SocialRequestFailure && problem.code === "VERSION_CONFLICT");
      }
    } finally {
      setPending(Boolean(pendingPublication(signedSlot)));
      setProgress(null);
      setBusy(false);
      operation.current = false;
    }
  }

  async function reloadVersion() {
    try {
      const { publication } = await requestSocial<{ publication: PublicPublication }>("posts/" + target);
      if (publication.deleted) throw new Error("This publication has been deleted.");
      setVersion(publication.version);
      setConflict(false);
      setError("");
      setStatus("Current version loaded. Review and resubmit your draft when ready.");
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The current version is unavailable.");
    }
  }

  function discard() {
    setDraft({ content: "", warning: "" });
    try { localStorage.removeItem(slot); } catch {}
    previewUrls.current.forEach((url) => URL.revokeObjectURL(url));
    previewUrls.current.clear();
    setImages([]);
    setConsent(false);
    setError("");
    setStatus("Draft discarded.");
  }

  return (
    <section className="composer" id={topLevel ? "composer" : undefined} aria-labelledby={domId + "-title"}>
      <form className="signed-composer" onSubmit={(event) => { event.preventDefault(); void publish(); }}>
        {deleting ? (
          <div><h2 id={domId + "-title"}>{title}</h2><p>Deletion hides the post in Kalki. Existing public IPFS copies may still be retrievable.</p></div>
        ) : (
          <>
            <div className="composer-top">
              <ProfileAvatar profile={profile} />
              <div className="composer-entry">
                <label htmlFor={topLevel ? "composer-text" : domId + "-text"} id={domId + "-title"}>{title}</label>
                <Textarea id={topLevel ? "composer-text" : domId + "-text"} ref={textarea} disabled={busy || pending}
                  value={draft.content} onChange={(event) => writeDraft({ ...draft, content: event.target.value })}
                  maxLength={publicationLimit * 2} rows={3} aria-describedby={domId + "-count"} />
              </div>
            </div>
            <label>Content warning (optional)
              <Input name="warning" disabled={busy || pending} maxLength={warningLimit * 2} value={draft.warning}
                onChange={(event) => writeDraft({ ...draft, warning: event.target.value })} />
            </label>
            {images.map((image, index) => (
              <div key={image.preview} className="signed-image">
                <Image src={image.preview} alt={image.altText || "Image preview"} width={120} height={80} unoptimized />
                <label>Image {index + 1} description
                  <Input value={image.altText} maxLength={altLimit * 2} disabled={pending || busy}
                    onChange={(event) => setImages(images.map((item, at) => at === index ? { ...item, altText: event.target.value } : item))} />
                </label>
                <div className="action-row">
                  <Button type="button" variant="outline" size="icon" disabled={pending || busy || !index}
                    aria-label={"Move image " + (index + 1) + " earlier"} onClick={() => adjustImage(index, -1)}><ArrowUp /></Button>
                  <Button type="button" variant="outline" size="icon" disabled={pending || busy || index === images.length - 1}
                    aria-label={"Move image " + (index + 1) + " later"} onClick={() => adjustImage(index, 1)}><ArrowDown /></Button>
                  <Button type="button" variant="outline" size="icon" disabled={pending || busy}
                    aria-label={"Remove image " + (index + 1)} onClick={() => removeImage(index)}><X /></Button>
                </div>
              </div>
            ))}
            {images.some(({ ready }) => !ready) && (
              <label className="ipfs-consent"><input type="checkbox" checked={consent} disabled={busy || pending}
                onChange={(event) => setConsent(event.target.checked)} /> Pin these images publicly to IPFS. Copies may remain available after deletion.</label>
            )}
            <input type="file" ref={fileInput} hidden multiple accept={imageTypes.join(",")} onChange={(event) => {
              selectFiles(event.target.files);
              event.target.value = "";
            }} />
            <div className="composer-toolbar">
              <Button type="button" variant="outline" disabled={!account.mediaEnabled || pending || busy || images.length >= attachmentLimit}
                onClick={() => fileInput.current?.click()}><ImagePlus /> {account.mediaEnabled ? "Add images" : "Image uploads unavailable"}</Button>
              <span id={domId + "-count"} className="composer-count">{codePoints(draft.content)}/{publicationLimit}</span>
            </div>
          </>
        )}
        {progress !== null && <label>Image upload <progress max={100} value={progress}>{progress}%</progress></label>}
        {!authorize && error && <p role="alert" className="form-error">{error}</p>}
        {status && <p role="status">{status}</p>}
        {conflict && <Button type="button" variant="outline" onClick={() => void reloadVersion()}>Load current version</Button>}
        <div className="action-row">
          {!deleting && <Button type="button" variant="ghost" disabled={pending || busy} onClick={discard}>Discard draft</Button>}
          <Button type="submit" ref={submitButton} disabled={busy || conflict}>{busy ? "Working…" : pending ? "Retry signed publication" : submit}</Button>
        </div>
      </form>
      {authorize && <DeviceApproval actor={profile.id} engagement={mode.action === "publication.quote"}
        origin={() => submitButton.current} close={() => setAuthorize(false)} resume={publish} />}
    </section>
  );
}
