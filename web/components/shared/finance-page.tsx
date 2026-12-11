import { PageHeading } from "@/components/shared/page-heading";
import { UnavailableState } from "@/components/shared/states";
import { financeRoutes, featureFlags, type FinanceRoute } from "@/lib/features";

export function FinancePage({ route }: { route: FinanceRoute }) {
  const { label, description, feature } = financeRoutes[route];
  return (
    <>
      <PageHeading title={label}>{!featureFlags[feature] && <span className="badge-upcoming">Upcoming</span>}</PageHeading>
      <UnavailableState title={label + " is unavailable"} description={description} />
    </>
  );
}
