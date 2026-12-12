import { ArrowUpRight, Layers3, UsersRound } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/shared/states";
import { buttonVariants } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PublicationCard } from "@/components/social/publication-card";
import { PublicationList } from "@/components/social/publication-list";
import { FollowingFeed } from "./following-feed";
import type { FeedItem } from "@/lib/social";

export function FeedPublications({ items }: { items: readonly FeedItem[] }) {
  return items.flatMap((item) => item.kind === "publication"
    ? <PublicationCard key={item.publication.id} publication={item.publication} />
    : []);
}

export function HomeFeed({ composer, endpoint, forYou = [], following = [] }: {
  composer?: ReactNode;
  forYou?: readonly FeedItem[];
  following?: readonly FeedItem[];
  endpoint?: string;
}) {
  return (
    <Tabs defaultValue="for-you" className="feed-tabs">
      <TabsList className="feed-tabs-list" aria-label="Home feed">
        <TabsTrigger value="for-you">Latest</TabsTrigger>
        <TabsTrigger value="following">Following</TabsTrigger>
      </TabsList>
      {composer}
      <TabsContent value="for-you" className="feed-panel" aria-label="For you publications">
        {endpoint ? <PublicationList endpoint={endpoint} empty="Your feed starts here" /> : forYou.some((item) => item.kind === "publication") ? <FeedPublications items={forYou} /> : (
          <EmptyState icon={Layers3} title="Your feed starts here" description="Public conversations, ideas, and updates from the Cardano community will appear here.">
            <Link href="/explore" className={buttonVariants({ variant: "outline", size: "sm" })}>
              Explore Kalki <ArrowUpRight size={15} aria-hidden="true" />
            </Link>
          </EmptyState>
        )}
      </TabsContent>
      <TabsContent value="following" className="feed-panel" aria-label="Following publications">
        {endpoint ? <FollowingFeed /> : following.some((item) => item.kind === "publication") ? <FeedPublications items={following} /> : (
          <EmptyState icon={UsersRound} title="No posts from people you follow" description="Posts from your network will appear after profile following is available." />
        )}
      </TabsContent>
    </Tabs>
  );
}
