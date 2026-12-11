"use client";

import { Share2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function ShareButton({ path, label = "Share", iconOnly = false }: {
  path: string;
  label?: string;
  iconOnly?: boolean;
}) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(new URL(path, window.location.origin).href);
      toast.success("Link copied");
    } catch {
      toast.error("Couldn’t copy the link");
    }
  }

  return (
    <Button variant={iconOnly ? "ghost" : "outline"} size={iconOnly ? "icon" : "sm"} onClick={copy} aria-label={label} title={label}>
      <Share2 size={16} aria-hidden="true" />{!iconOnly && label}
    </Button>
  );
}
