"use client";

import { useId, useState } from "react";

interface AccessCodeResult {
  code: string;
  formattedCode: string;
  expiresAt: string;
  error?: undefined;
}
type ActionResult = AccessCodeResult | { error: string };

interface AccessCodeCardProps {
  personName: string;
  onGenerate: (ttlHours: 1 | 24) => Promise<ActionResult>;
  onRegenerate: (ttlHours: 1 | 24) => Promise<ActionResult>;
  onRevoke: () => Promise<{ ok: boolean }>;
  /** Opts into dark: classes — only the adults contact page sets this
   * (matching ProfileDashboardTheme.enableDarkMode); the gym client page
   * doesn't, so this card stays exactly as it looked there. */
  dm?: boolean;
  /** Inside the Guidance screen: its charcoal and lavender tokens. */
  guidance?: boolean;
}

/** Class names for each part of the card, by where it's shown. */
function looks(dm: boolean, guidance: boolean) {
  if (guidance) {
    const outline =
      "rounded-lg border py-2 text-sm hover:bg-[var(--gm-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gm-accent)] disabled:opacity-50";
    return {
      card: "rounded-2xl border border-[var(--gm-border)] bg-[var(--gm-card)]",
      toggle: "rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--gm-accent)]",
      title: "text-[var(--gm-text)]",
      chevron: "text-[var(--gm-text-secondary)]",
      body: "text-[var(--gm-text-secondary)]",
      fine: "text-[var(--gm-text-muted)]",
      select: "border-[var(--gm-border-strong)] bg-[var(--gm-raised)] text-[var(--gm-text)]",
      primary: "bg-[var(--gm-accent)] text-[var(--gm-on-accent)] hover:bg-[var(--gm-accent-hover)]",
      button: `${outline} border-[var(--gm-border-strong)] text-[var(--gm-text)]`,
      danger: `${outline} border-[var(--gm-border-strong)] text-[var(--gm-error-text)]`,
      error: "text-[var(--gm-error-text)]",
    };
  }
  const when = (classes: string) => (dm ? ` ${classes}` : "");
  return {
    card: `rounded-xl border border-gray-200${when("dark:border-white/10 dark:bg-[var(--color-dashboard-dark-card)]")}`,
    toggle: "",
    title: `text-gray-900${when("dark:text-white")}`,
    chevron: `text-gray-400${when("dark:text-gray-500")}`,
    body: `text-gray-500${when("dark:text-gray-400")}`,
    fine: `text-gray-400${when("dark:text-gray-500")}`,
    select: `border-gray-200${when("dark:border-white/10 dark:bg-white/5 dark:text-white")}`,
    primary: "bg-[var(--color-dashboard-primary)] text-white",
    button: `rounded-lg border border-gray-200 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50${when("dark:border-white/10 dark:text-gray-300 dark:hover:bg-white/5")}`,
    danger: `rounded-lg border border-red-200 py-2 text-sm text-red-600 hover:bg-red-50 disabled:opacity-50${when("dark:border-red-500/30 dark:text-red-400 dark:hover:bg-red-500/10")}`,
    error: `text-red-600${when("dark:text-red-400")}`,
  };
}

/** Built from `personName` alone (never passed in as a function prop) —
 * a Server Component can only pass an actual Server Action reference (or
 * a .bind() of one) to a "use client" component; an inline closure like
 * `(code) => \`Hi ${name}...\`` throws during RSC serialization. That bug
 * previously broke this exact page (see git history) for onGenerate/
 * onRegenerate/onRevoke, which were fixed with .bind() — this was the
 * same bug hiding in what used to be a `buildWhatsAppMessage` prop. */
function buildWhatsAppMessage(personName: string, formattedCode: string): string {
  return `Hi ${personName}! Here's your Tistra Health access code: ${formattedCode}. Go to tistrahealth.com/my-progress, enter your WhatsApp number and this code to view your dashboard. It works once and expires soon.`;
}

/** "Generate access code" — shared by the adults and gym dashboards (see
 * ContactDashboard/ClientDashboard) rather than two copies, same pattern
 * as NutritionGoalFields/DietaryPreferencesFields. The plaintext code is
 * only ever held in this component's own state, shown once, and never
 * sent anywhere except the copy-to-clipboard/WhatsApp-message actions the
 * person explicitly clicks — never logged (see the server actions this
 * calls, which only ever return it once at generation time). */
export function AccessCodeCard({ personName, onGenerate, onRegenerate, onRevoke, dm, guidance }: AccessCodeCardProps) {
  const look = looks(!!dm, !!guidance);
  const expiryId = useId();
  const [expanded, setExpanded] = useState(false);
  const [result, setResult] = useState<AccessCodeResult | null>(null);
  const [ttlHours, setTtlHours] = useState<1 | 24>(24);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"code" | "message" | null>(null);

  async function run(action: (ttlHours: 1 | 24) => Promise<ActionResult>) {
    setLoading(true);
    setError(null);
    setCopied(null);
    const res = await action(ttlHours);
    setLoading(false);
    if (!("code" in res)) {
      setError(res.error);
      setResult(null);
      return;
    }
    setResult(res);
  }

  async function handleRevoke() {
    setLoading(true);
    await onRevoke();
    setLoading(false);
    setResult(null);
  }

  async function copyText(text: string, which: "code" | "message") {
    await navigator.clipboard.writeText(text);
    setCopied(which);
  }

  return (
    <div className={look.card}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className={`w-full flex items-center justify-between gap-3 p-5 text-left ${look.toggle}`}
      >
        <span>
          <span className={`block text-sm font-semibold ${look.title}`}>
            Allow {personName}
            {" "}to see their data
          </span>
          {guidance && !expanded && <span className={`mt-0.5 block text-sm ${look.body}`}>Generate an access code to share with them</span>}
        </span>
        <svg
          className={`w-4 h-4 flex-shrink-0 transition-transform ${expanded ? "rotate-180" : ""} ${look.chevron}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {expanded && (
        <div className="px-5 pb-5">
          {/* {" "} after the interpolation, not a plain source space — a
              literal space right after {personName} on the same JSX line
              gets silently dropped by Next's SWC compiler (confirmed via a
              direct render test: renders "NametextTextTextcan see..." with
              no gap), unlike Babel which preserves it. */}
          <p className={`text-sm mb-4 ${look.body}`}>
            {personName}{" "}
            can see their own data on a private link — you&apos;ll need to send them a one-time code so they can
            open it. Generate a code below and share it with them.
          </p>

          {!result && (
            <>
              <div className="flex items-center gap-3 mb-4">
                <label htmlFor={expiryId} className={`text-xs ${look.body}`}>Expires in</label>
                <select
                  id={expiryId}
                  value={ttlHours}
                  onChange={(e) => setTtlHours(Number(e.target.value) as 1 | 24)}
                  className={`text-sm rounded-lg border px-2 py-1.5 ${look.select}`}
                >
                  <option value={24}>24 hours</option>
                  <option value={1}>1 hour</option>
                </select>
              </div>
              <button
                onClick={() => run(onGenerate)}
                disabled={loading}
                className={`w-full font-semibold rounded-xl py-3 text-sm disabled:opacity-50 ${look.primary}`}
              >
                {loading ? "Generating…" : "Generate access code"}
              </button>
            </>
          )}

          {result && (
            <div className="space-y-3">
              <div className="text-center">
                <p className={`text-2xl font-bold tracking-widest ${look.title}`}>{result.formattedCode}</p>
                <p className={`text-xs mt-1 ${look.fine}`}>
                  This code works once and expires {new Date(result.expiresAt).toLocaleString()}. Only share it with{" "}
                  {personName}.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => copyText(result.code, "code")}
                  className={look.button}
                >
                  {copied === "code" ? "Copied!" : "Copy code"}
                </button>
                <button
                  onClick={() => copyText(buildWhatsAppMessage(personName, result.formattedCode), "message")}
                  className={look.button}
                >
                  {copied === "message" ? "Copied!" : "Copy WhatsApp message"}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => run(onRegenerate)}
                  disabled={loading}
                  className={look.button}
                >
                  Regenerate code
                </button>
                <button
                  onClick={handleRevoke}
                  disabled={loading}
                  className={look.danger}
                >
                  Revoke code
                </button>
              </div>
            </div>
          )}

          {error && <p role="alert" className={`text-sm mt-3 ${look.error}`}>{error}</p>}
        </div>
      )}
    </div>
  );
}
