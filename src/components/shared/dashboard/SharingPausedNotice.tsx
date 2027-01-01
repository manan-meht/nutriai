import { sharingPausedNotice } from "@nutriai/dashboard-core";

/** Tells a coach or family member that the meals they'd expect to see are
 * hidden, not missing. Shown on the person's page and, in Guidance mode, in
 * that screen's own colours. */
export function SharingPausedNotice({
  firstName,
  pausedAt,
  timezone,
  guidance,
  dm,
}: {
  firstName: string;
  pausedAt: string;
  timezone?: string;
  guidance?: boolean;
  /** The page supports dark mode. */
  dm?: boolean;
}) {
  return (
    <p
      role="status"
      className={
        guidance
          ? "rounded-xl border border-[var(--gm-border-strong)] bg-[var(--gm-card)] px-4 py-3 text-sm text-[var(--gm-text)]"
          : `rounded-2xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700 ${
              dm ? "dark:border-white/10 dark:bg-white/5 dark:text-gray-200" : ""
            }`
      }
    >
      {sharingPausedNotice(firstName, pausedAt, timezone)}
    </p>
  );
}
