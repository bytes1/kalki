import { Search } from "lucide-react";
import Link from "next/link";
import { Input } from "@/components/ui/input";

export function SearchLink() {
  return (
    <Link href="/explore#search" className="search-link">
      <Search size={17} aria-hidden="true" />
      <span>Search Kalki</span>
    </Link>
  );
}

export function SearchField() {
  return (
    <div className="search-field" id="search">
      <label htmlFor="discovery-search">Search Kalki</label>
      <div className="search-input-wrap">
        <Search size={17} aria-hidden="true" />
        <Input
          id="discovery-search"
          type="search"
          placeholder="Publications, people, and communities"
          aria-describedby="search-availability"
          disabled
        />
      </div>
      <p id="search-availability">Search will be available when public discovery is connected.</p>
    </div>
  );
}
