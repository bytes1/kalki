"use client";

import { Bookmark, Ellipsis, Heart, MessageCircle, Repeat2 } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { ProfileAvatar } from "@/components/profile/profile-avatar";
import { ShareButton } from "@/components/shared/share-button";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { featureFlags } from "@/lib/features";
import type { Publication } from "@/lib/social";

const actions = [
  { label: "Reply", icon: MessageCircle },
  { label: "Like", icon: Heart },
  { label: "Repost", icon: Repeat2 },
  { label: "Bookmark", icon: Bookmark },
];

export function PublicationCard({ publication }: { publication: Publication }) {
  const { id, author, published, text, media } = publication;
  return (
    <article className="publication">
      <Link href={"/u/" + encodeURIComponent(author.handle)} aria-label={author.displayName + " profile"} tabIndex={-1}>
        <ProfileAvatar profile={author} />
      </Link>
      <div className="publication-body">
        <div className="publication-header">
          <Link href={"/u/" + encodeURIComponent(author.handle)}><strong>{author.displayName}</strong> <span>@{author.handle}</span></Link>
          <Link href={"/post/" + encodeURIComponent(id)}><time dateTime={published.dateTime}>{published.label}</time></Link>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="More publication actions"><Ellipsis aria-hidden="true" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild><Link href={"/post/" + encodeURIComponent(id)}>View publication</Link></DropdownMenuItem>
              <DropdownMenuItem disabled={!featureFlags.tipping}>Tip author (upcoming)</DropdownMenuItem>
              <DropdownMenuItem disabled>Report (unavailable)</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <p>{text}</p>
        {media && <Image src={media.src} alt={media.alt} width={media.width} height={media.height} className="publication-media" />}
        <div className="publication-actions" aria-label="Publication actions">
          {actions.map(({ label, icon: Icon }) => (
            <Button key={label} variant="ghost" size="icon" disabled={!featureFlags.socialGraph} aria-label={label + " unavailable"}>
              <Icon aria-hidden="true" />
            </Button>
          ))}
          <ShareButton path={"/post/" + encodeURIComponent(id)} label="Share publication" iconOnly />
        </div>
      </div>
    </article>
  );
}
