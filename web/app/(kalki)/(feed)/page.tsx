import { PageHeading } from "@/components/shared/page-heading";
import { HomeFeed } from "@/components/social/home-feed";
import { PostComposer } from "@/components/social/post-composer";

export default function Home() {
  return (
    <>
      <PageHeading title="Home" />
      <HomeFeed composer={<PostComposer />} endpoint="feed" />
    </>
  );
}
