import type { Metadata } from "next";
import { MessageCircle } from "lucide-react";
import { PageHeading } from "@/components/shared/page-heading";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Messages" };

export default function Messages() {
  return (
    <>
      <PageHeading title="Messages" description="Private conversations with other members.">
        <Button size="sm" variant="outline" disabled>New message</Button>
      </PageHeading>
      <section className="conversation-list" aria-label="Conversations">
        <h2>Inbox</h2>
        <EmptyState icon={MessageCircle} title="No conversations yet" description="Messaging will be available after account sign-in is enabled." />
      </section>
    </>
  );
}
