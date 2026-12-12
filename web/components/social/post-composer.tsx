"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChartNoAxesColumn, ImagePlus, Smile, Trash2, WalletCards, X } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { toast } from "sonner";
import { ProfileAvatar } from "@/components/profile/profile-avatar";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { featureFlags } from "@/lib/features";
import { codePoints, imageTypes, maxImageBytes, publicationLimit as limit } from "@/lib/publications/contracts";
import { SignedComposer, type ComposerMode } from "./signed-composer";
import { usePublicationAccount } from "./publication-account";

export const draftKey = "kalki-post-draft";
const draftEvent = "kalki:draft";
const emojis = ["👋", "✨", "💬", "💙", "🎉", "🌱"];

let transientDraft = "";

function subscribe(callback: () => void) {
  window.addEventListener(draftEvent, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(draftEvent, callback);
    window.removeEventListener("storage", callback);
  };
}

function readDraft() {
  try {
    return Array.from(window.localStorage.getItem(draftKey) ?? "").slice(0, limit).join("");
  } catch {
    return transientDraft;
  }
}

function writeDraft(value: string) {
  transientDraft = value;
  try {
    if (value) window.localStorage.setItem(draftKey, value);
    else window.localStorage.removeItem(draftKey);
  } catch {
    // Keep the text in memory if browser storage is unavailable.
  }
  window.dispatchEvent(new Event(draftEvent));
}

function GuestComposer() {
  const draft = useSyncExternalStore(subscribe, readDraft, () => "");
  const [image, setImage] = useState<{ name: string; url: string } | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [attachmentError, setAttachmentError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (window.location.hash === "#composer") textarea.current?.focus();
  }, []);

  useEffect(() => () => {
    if (image) URL.revokeObjectURL(image.url);
  }, [image]);

  function attach(file: File) {
    setAttachmentError("");
    if (!imageTypes.some((mime) => mime === file.type) || file.size > maxImageBytes) {
      setAttachmentError("Choose a JPEG, PNG, or WebP image up to 4 MiB.");
      return;
    }
    setImage({ name: file.name, url: URL.createObjectURL(file) });
  }

  function insertEmoji(emoji: string) {
    const start = textarea.current?.selectionStart ?? draft.length;
    const end = textarea.current?.selectionEnd ?? draft.length;
    const nextDraft = draft.slice(0, start) + emoji + draft.slice(end);
    if (codePoints(nextDraft) > limit) return;
    writeDraft(nextDraft);
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  }

  return (
    <section className="composer" id="composer" aria-labelledby="composer-title">
      <div className="composer-top">
        <ProfileAvatar />
        <div className="composer-entry">
          <label htmlFor="composer-text" id="composer-title">Create a post</label>
          <Textarea
            ref={textarea}
            id="composer-text"
            placeholder="What’s on your mind?"
            rows={2}
            maxLength={limit * 2}
            value={draft}
            aria-describedby="composer-count composer-status"
            onChange={(event) => writeDraft(Array.from(event.target.value).slice(0, limit).join(""))}
          />
        </div>
      </div>
      {image && (
        <div className="attachment-preview">
          <Image fill sizes="(max-width: 600px) 100vw, 550px" src={image.url} alt={"Local preview of " + image.name} unoptimized />
          <Button variant="secondary" size="icon" onClick={() => setImage(null)} aria-label="Remove image"><X aria-hidden="true" /></Button>
          <span>Local preview</span>
        </div>
      )}
      {attachmentError && <p role="alert" className="form-error">{attachmentError}</p>}
      <input
        ref={input}
        type="file"
        accept={imageTypes.join(",")}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) attach(file);
          event.target.value = "";
        }}
      />
      <div className="composer-toolbar">
        <div className="composer-tools">
          <Button variant="ghost" size="icon" onClick={() => input.current?.click()} aria-label="Preview an image" title="Preview an image">
            <ImagePlus aria-hidden="true" />
          </Button>
          <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Insert emoji" title="Insert emoji"><Smile aria-hidden="true" /></Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="emoji-picker" aria-label="Emoji choices">
              {emojis.map((emoji) => (
                <Button key={emoji} variant="ghost" size="icon" type="button" onClick={() => insertEmoji(emoji)}>{emoji}</Button>
              ))}
            </PopoverContent>
          </Popover>
          <Button variant="ghost" size="icon" disabled aria-label="Polls unavailable" title="Polls are upcoming"><ChartNoAxesColumn aria-hidden="true" /></Button>
          <Button variant="ghost" size="icon" disabled={!featureFlags.payments} aria-label="Financial attachments unavailable" title="Financial attachments are upcoming">
            <WalletCards aria-hidden="true" />
          </Button>
          {(draft || image) && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Discard draft" title="Discard draft"><Trash2 aria-hidden="true" /></Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Discard this draft?</AlertDialogTitle>
                  <AlertDialogDescription>This removes the text and image preview from this device.</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep editing</AlertDialogCancel>
                  <AlertDialogAction onClick={() => {
                    writeDraft("");
                    setImage(null);
                    setAttachmentError("");
                    toast.success("Draft discarded");
                  }}>Discard draft</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
        <div className="composer-actions">
          <span id="composer-count" className="composer-count">{codePoints(draft)}/{limit}</span>
          <Button size="sm" disabled aria-describedby="composer-status">Publish</Button>
        </div>
      </div>
      <p id="composer-status" className="composer-status">Sign in with your wallet to publish.</p>
    </section>
  );
}

export function PostComposer({ mode = { action: "publication.create" }, onDone }: { mode?: ComposerMode; onDone?: () => void }) {
  const { signedIn, profile, profileError } = usePublicationAccount();
  if (profile) return <SignedComposer key={profile.id + ":" + mode.action} profile={profile} mode={mode} onDone={onDone} />;
  if (!signedIn) return mode.action === "publication.create" ? <GuestComposer /> : <p className="composer">Sign in with your wallet to reply.</p>;
  return (
    <section className="composer" id={mode.action === "publication.create" ? "composer" : undefined}>
      {profileError ? <p role="alert">Your profile is temporarily unavailable. Reload this page to try again.</p>
        : profile === undefined ? <p role="status">Loading your public profile…</p>
          : <Link href="/profile">Create a public profile to publish.</Link>}
    </section>
  );
}
