import Link from "next/link";

export function BrandMark({ className = "" }: { className?: string }) {
  return <span aria-hidden="true" className={"brand-mark " + className}><i /><i /><i /></span>;
}

export function Brand({ iconOnly = false }: { iconOnly?: boolean }) {
  return (
    <Link href="/" className="brand" aria-label="Kalki home">
      <BrandMark />
      <span className={iconOnly ? "sr-only" : "brand-name"}>Kalki<span>.</span></span>
    </Link>
  );
}
