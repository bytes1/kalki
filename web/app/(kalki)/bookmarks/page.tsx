import type { Metadata } from "next";
import { PageHeading } from "@/components/shared/page-heading";
import { SavedPublications } from "@/components/social/graph-pages";

export const metadata: Metadata = { title: "Bookmarks" };

export default function Bookmarks() {
  return (
    <>
      <PageHeading title="Bookmarks" />
      <SavedPublications />
    </>
  );
}
