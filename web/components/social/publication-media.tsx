"use client";

import { useState } from "react";
import Image from "next/image";
import type { PublicMedia } from "@/lib/publications/contracts";

export function PublicationImage({ image }: { image: PublicMedia }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <p className="publication-image-error">Image unavailable · {image.altText}</p>;
  return <Image src={"/api/v1/media/" + image.mediaId} alt={image.altText} width={image.width} height={image.height}
    unoptimized className="publication-media" onError={() => setBroken(true)} />;
}
