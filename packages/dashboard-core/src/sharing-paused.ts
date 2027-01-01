/** What a coach or family member is told when the person they track has
 * paused sharing. Without it, hidden meals would look like nothing was
 * logged. Shared by web and app so both say the same thing.
 *
 * The date is the person's own calendar day, so it's left out when their
 * timezone isn't known rather than shown in someone else's. */
export function sharingPausedNotice(firstName: string, pausedAt: string, timezone?: string): string {
  const day = timezone ? dayIn(pausedAt, timezone) : null;
  return `${firstName} paused sharing${day ? ` on ${day}` : ""}. Meals logged since then are hidden until they resume.`;
}

function dayIn(at: string, timezone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: timezone }).format(new Date(at));
  } catch {
    return null;
  }
}

/** Under the button the tracked person presses. Says what resuming does,
 * because it shares the meals logged in between as well. */
export function pauseSharingHint(isPaused: boolean): string {
  return isPaused
    ? "Meals you log now stay hidden. When you resume, they're shared too."
    : "You can keep logging on WhatsApp. New meals stay hidden until you resume, and are shared then.";
}
