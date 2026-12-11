import type { Metadata } from "next";
import { UsersRound } from "lucide-react";
import { PageHeading } from "@/components/shared/page-heading";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Communities" };

export default function Communities() {
  return (
    <>
      <PageHeading title="Communities" description="Find groups and public conversations by interest.">
        <Button variant="outline" size="sm" disabled>New community</Button>
      </PageHeading>
      <EmptyState icon={UsersRound} title="No public communities yet" description="Community discovery will open when groups are available." />
    </>
  );
}
