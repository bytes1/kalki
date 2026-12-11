import type { Metadata } from "next";
import { Bookmark } from "lucide-react";
import { PageHeading } from "@/components/shared/page-heading";
import { EmptyState } from "@/components/shared/states";

export const metadata: Metadata = { title: "Bookmarks" };

export default function Bookmarks() {
  return (
    <>
      <PageHeading title="Bookmarks" />
      <EmptyState icon={Bookmark} title="No saved posts" description="Save publications here when account bookmarks become available." />
    </>
  );
}
