"use client";

import { useState } from "react";
import { Bookmark, Ellipsis, Heart, MessageCircle, Quote, Repeat2 } from "lucide-react";
import Link from "next/link";
import { ProfileAvatar } from "@/components/profile/profile-avatar";
import { ProfileGraphControls } from "@/components/profile/profile-graph";
import { ShareButton } from "@/components/shared/share-button";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { maxThreadDepth, type PublicPublication } from "@/lib/publications/contracts";
import { usePublicationAccount } from "./publication-account";
import { PublicationImage } from "./publication-media";
import { PostComposer } from "./post-composer";
import { EngagementControl } from "./engagement-control";
import { PaymentAction } from "@/components/wallet/payment-dialog";
import { paymentAmount } from "@/lib/payments/display";
import { PublicationVerificationControl } from "./publication-verification";

const unavailableActions = [
  { label: "Like", icon: Heart }, { label: "Repost", icon: Repeat2 }, { label: "Bookmark", icon: Bookmark },
];
const dateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function PublicationCard({ publication }: { publication: PublicPublication }) {
  const { id, author, createdAt, text, media, contentWarning, deleted, version } = publication;
  const [revealed, setRevealed] = useState(false);
  const [action, setAction] = useState<"publication.edit" | "publication.delete" | "publication.quote" | "author" | null>(null);
  const { profile, accountKey } = usePublicationAccount();
  const owner = profile?.id === author.id && !deleted;
  const engagement = publication.engagement;
  const viewer = engagement?.viewer;
  const reposter = publication.activity?.repostedBy;
  const href = "/post/" + id;
  const content = (
    <div className="publication-content">
      {text && <p>{text}</p>}
      {publication.quote !== undefined && (publication.quote ? (
        <Link className="quote-preview" href={"/post/" + publication.quote.id}>
          <strong>@{publication.quote.author.handle}</strong>
          <p>{publication.quote.contentWarning ? "Content warning · " + publication.quote.contentWarning
            : publication.quote.text || "View quoted publication"}</p>
        </Link>
      ) : <p className="quote-preview">This quoted publication is unavailable.</p>)}
      {media.length > 0 && (
        <div className="publication-images">
          {media.map((image) => <PublicationImage key={image.mediaId} image={image} />)}
        </div>
      )}
    </div>
  );

  return (
    <article className="publication">
      {!deleted && <Link href={"/u/" + author.handle} aria-label={author.displayName + " profile"} tabIndex={-1}>
        <ProfileAvatar profile={author} />
      </Link>}
      <div className="publication-body">
        {reposter && <Link className="publication-repost" href={"/u/" + reposter.handle}>@{reposter.handle} reposted</Link>}
        <div className="publication-header">
          {deleted ? <Link href={href}>Deleted publication</Link>
            : <Link href={"/u/" + author.handle}><strong>{author.displayName}</strong> <span>@{author.handle}</span></Link>}
          {!deleted && <Link href={href}><time dateTime={createdAt}>{dateFormat.format(new Date(createdAt))}</time></Link>}
          {!deleted && version > 1 && <span className="composer-status">Edited</span>}
          {!deleted && <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="More publication actions"><Ellipsis aria-hidden="true" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild><Link href={href}>View publication</Link></DropdownMenuItem>
              {profile && !owner && engagement && <DropdownMenuItem onSelect={() => setAction("author")}>Follow options for @{author.handle}</DropdownMenuItem>}
              {owner && <DropdownMenuItem onSelect={() => setAction("publication.edit")}>Edit</DropdownMenuItem>}
              {owner && <DropdownMenuItem onSelect={() => setAction("publication.delete")}>Delete</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>
        {deleted ? <p>This publication has been deleted.</p> : (
          <>
            {contentWarning && <div className="publication-warning">
              <p>{contentWarning}</p>
              <Button variant="outline" size="sm" aria-expanded={revealed} onClick={() => setRevealed((value) => !value)}>
                {revealed ? "Hide publication" : "Reveal publication"}
              </Button>
            </div>}
            {(!contentWarning || revealed) && content}
          </>
        )}
        <div className="publication-actions" aria-label="Publication actions">
          <Button asChild variant="ghost" size="sm"><Link href={href + "#replies"}>
            <MessageCircle aria-hidden="true" />{publication.replies} {publication.replies === 1 ? "reply" : "replies"}
          </Link></Button>
          {!deleted && publication.depth < maxThreadDepth && <Button asChild variant="ghost" size="sm"><Link href={href + "#reply"}>Reply</Link></Button>}
          {!deleted && !engagement && unavailableActions.map(({ label, icon: Icon }) => (
            <Button key={label} variant="ghost" size="icon" disabled aria-label={label + " unavailable"}><Icon aria-hidden="true" /></Button>
          ))}
          {!deleted && engagement && <div className="action-row" key={accountKey ?? "guest"}>
            <EngagementControl id={id} active={Boolean(viewer?.liked)} labels={["Like", "Unlike"]} count={engagement.likes}
              disabled={!viewer} command={{ enable: "reaction.like", disable: "reaction.unlike" }}><Heart aria-hidden="true" /></EngagementControl>
            <EngagementControl id={id} active={Boolean(viewer?.reposted)} labels={["Repost", "Undo repost"]} count={engagement.reposts}
              disabled={!viewer} command={{ enable: "repost.create", disable: "repost.delete" }}><Repeat2 aria-hidden="true" /></EngagementControl>
            <Button variant="ghost" size="sm" disabled={!profile} aria-label="Quote publication" title="Quote publication" onClick={() => setAction("publication.quote")}>
              <Quote aria-hidden="true" />{engagement.quotes.toLocaleString("en")}
            </Button>
            <EngagementControl id={id} active={Boolean(viewer?.bookmarked)} labels={["Save bookmark", "Remove bookmark"]}
              disabled={!viewer} command={{ preference: "bookmarks" }}><Bookmark aria-hidden="true" /></EngagementControl>
          </div>}
          <ShareButton path={href} label="Share publication" iconOnly />
          {!deleted && <PublicationVerificationControl publicationId={id} version={version} anchor={publication.anchor} />}
          {!deleted && <PaymentAction label="Tip" compact ownerId={author.id} target={{ handle: author.handle, publicationId: id, tip: true }} />}
          {!deleted && publication.confirmedAdaTips && publication.confirmedAdaTips !== "0" &&
            <span className="composer-status">{paymentAmount("lovelace", publication.confirmedAdaTips)} tipped</span>}
        </div>
      </div>
      {profile && !deleted && <Sheet open={Boolean(action)} onOpenChange={(open) => { if (!open) setAction(null); }}>
        <SheetContent className="publication-sheet">
          <SheetHeader className="sr-only">
            <SheetTitle>{action === "author" ? "Follow options" : action === "publication.quote" ? "Quote publication"
              : action === "publication.delete" ? "Delete publication" : "Edit publication"}</SheetTitle>
            <SheetDescription>Confirm changes with your authorized social key.</SheetDescription>
          </SheetHeader>
          {action === "author" ? <div className="composer"><p>@{author.handle}</p><ProfileGraphControls id={author.id} handle={author.handle} /></div>
            : action === "publication.quote" ? <PostComposer mode={{ action, quotedId: id }} onDone={() => setAction(null)} />
              : action && owner && <PostComposer mode={{ action, publication }} onDone={() => setAction(null)} />}
        </SheetContent>
      </Sheet>}
    </article>
  );
}
