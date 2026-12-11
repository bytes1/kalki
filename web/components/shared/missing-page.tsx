import { ArrowLeft, FileSearch } from "lucide-react";
import Link from "next/link";
import { PageHeading } from "@/components/shared/page-heading";
import { EmptyState } from "@/components/shared/states";
import { buttonVariants } from "@/components/ui/button";

export function MissingPage() {
  return (
    <>
      <PageHeading title="Page unavailable" />
      <EmptyState icon={FileSearch} title="We couldn’t find that page" description="The address may have changed, or this publication or profile isn’t available.">
        <Link href="/" className={buttonVariants({ variant: "outline" })}><ArrowLeft size={16} aria-hidden="true" /> Back to home</Link>
      </EmptyState>
    </>
  );
}
