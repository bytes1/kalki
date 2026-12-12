import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { CircleAlert, Inbox, LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

type StateProps = {
  title: string;
  description?: string;
  icon?: LucideIcon;
  children?: ReactNode;
  compact?: boolean;
};

export function EmptyState({ title, description, icon: Icon = Inbox, children, compact = false }: StateProps) {
  return (
    <div className={compact ? "empty-state empty-state-compact" : "empty-state"}>
      <span className="state-icon" aria-hidden="true"><Icon size={22} strokeWidth={1.6} /></span>
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      {children && <div className="state-actions">{children}</div>}
    </div>
  );
}

export function UnavailableState(props: StateProps) {
  return <EmptyState icon={LockKeyhole} {...props} />;
}

export function ErrorState({ retry }: { retry: () => void }) {
  return (
    <div role="alert">
      <EmptyState icon={CircleAlert} title="This page couldn’t load" description="Try loading it again.">
        <Button variant="outline" onClick={retry}>Try again</Button>
      </EmptyState>
    </div>
  );
}

export function FeedSkeleton() {
  return (
    <section className="feed-skeleton" aria-busy="true" aria-label="Loading publications">
      {[0, 1, 2].map((row) => (
        <div className="skeleton-row" key={row}>
          <Skeleton className="size-10 rounded-full" />
          <div className="grow space-y-3">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-3/4" />
          </div>
        </div>
      ))}
    </section>
  );
}
