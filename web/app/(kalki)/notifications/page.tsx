import type { Metadata } from "next";
import { AtSign, Bell } from "lucide-react";
import { PageHeading } from "@/components/shared/page-heading";
import { EmptyState } from "@/components/shared/states";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";

export const metadata: Metadata = { title: "Notifications" };

export default function Notifications() {
  return (
    <>
      <PageHeading title="Notifications" />
      <Tabs defaultValue="all" className="feed-tabs">
        <TabsList className="feed-tabs-list" aria-label="Notification filter">
          <TabsTrigger value="all">All</TabsTrigger><TabsTrigger value="mentions">Mentions</TabsTrigger>
        </TabsList>
        <TabsContent value="all"><EmptyState icon={Bell} title="No notifications" description="Replies and other activity will appear after you connect an account." /></TabsContent>
        <TabsContent value="mentions"><EmptyState icon={AtSign} title="No mentions" description="Notifications for @mentions will appear here." /></TabsContent>
      </Tabs>
    </>
  );
}
