"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { MealPhotoModal } from "@/components/shared/dashboard/MealPhotoModal";

// A meal's photo in Guidance: a thumbnail beside what was in the meal,
// opening the dashboards' own full-size view.

/** Photo links last an hour (view.ts's photoUrl). Past this, ask for new ones. */
const LINKS_FRESH_MS = 50 * 60 * 1000;

/**
 * Reloads the page's data when meals are about to be shown from a page
 * that has sat open too long for its photo links to still work.
 *
 * `showing` is 0 while the meals are hidden, and changes when more of them
 * are revealed. It asks once per reveal, so a device whose clock is wrong
 * can't make it reload over and over.
 */
export function useFreshPhotoLinks(showing: number, generatedAt: string) {
  const router = useRouter();
  const askedFor = useRef(0);
  useEffect(() => {
    if (showing === 0) {
      askedFor.current = 0;
      return;
    }
    if (askedFor.current === showing || Date.now() - Date.parse(generatedAt) < LINKS_FRESH_MS) return;
    askedFor.current = showing;
    router.refresh();
  }, [showing, generatedAt, router]);
}

export function MealPhoto({ url, label }: { url: string | null; label: string }) {
  const [open, setOpen] = useState(false);
  // By link rather than a plain flag, so a new link gets its own try.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!url || failedUrl === url) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`View the ${label.toLowerCase()} photo full size`}
        className="h-20 w-20 shrink-0 overflow-hidden rounded-xl bg-[var(--gm-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gm-accent)]"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived signed storage link, not a local asset */}
        <img src={url} alt="" loading="lazy" onError={() => setFailedUrl(url)} className="h-full w-full object-cover" />
      </button>
      {open && <MealPhotoModal url={url} label={label} onClose={() => setOpen(false)} />}
    </>
  );
}
