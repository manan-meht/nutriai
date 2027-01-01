export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { END_USER_DASHBOARD_ENABLED, PARENT_DASHBOARD_ACCESS_ENABLED } from "@/lib/billing/feature-flags";
import { getEndUserSession } from "@/lib/end-user/session";
import { getEndUserDashboard, hasAcceptedConsent, getInviter } from "@/lib/end-user/dashboard-service";
import { MyProgressDashboardClient } from "@/components/end-user/MyProgressDashboardClient";
import { ConsentForm } from "@/components/end-user/ConsentForm";
import { FoodQualitySection } from "@/components/food-quality/FoodQualitySection";
import { foodQualityForPage } from "@/lib/food-quality/view";
import { guidanceActionsFor } from "@/lib/guidance/bound-actions";
import { loadGuidanceDashboard, loadGuidanceEntry } from "@/lib/guidance/view";
import { createServiceClient } from "@/lib/supabase/server";

// The consent screen ("Review your Tistra Health access") renders inline
// here rather than as its own /my-progress/consent route — a standalone
// page route costs ~1.5MB of near-fixed Worker bundle overhead in this
// app's Cloudflare Pages build (see git history: this previously pushed
// the Worker bundle over the 25 MiB limit and failed a deploy), which a
// one-screen consent gate doesn't justify. Same session/dashboard-gating
// logic either way, just one fewer route file.
export default async function MyProgressDashboardPage() {
  if (!END_USER_DASHBOARD_ENABLED && !PARENT_DASHBOARD_ACCESS_ENABLED) redirect("/");

  const session = await getEndUserSession();
  if (!session) redirect("/my-progress");

  if (!(await hasAcceptedConsent(session.contactId))) {
    const inviter = await getInviter(session.contactId, session.contactType);
    return (
      <main className="min-h-screen flex items-center justify-center bg-neutral-50 px-4 py-12">
        <div className="w-full max-w-sm">
          <h1 className="text-xl font-semibold text-neutral-900 text-center mb-4">
            Review your Tistra Health access
          </h1>
          <ConsentForm inviterName={inviter?.name ?? null} inviterRole={inviter?.role ?? "family_owner"} />
        </div>
      </main>
    );
  }

  const [dashboard, guidanceEntry, guidance, foodQuality] = await Promise.all([
    getEndUserDashboard(session.contactId, session.contactType),
    // /my-progress offers Guidance to family contacts only.
    session.contactType === "adults" ? loadGuidanceEntry(createServiceClient(), session.contactId) : null,
    session.contactType === "adults" ? loadGuidanceDashboard(createServiceClient(), { contactId: session.contactId, ownView: true }) : null,
    foodQualityForPage(createServiceClient(), { contactId: session.contactId, contactType: session.contactType, actor: { kind: "end_user_session", contactId: session.contactId } }),
  ]);

  return (
    <MyProgressDashboardClient
      dashboard={dashboard}
      guidanceMode={guidanceEntry?.visible ? guidanceEntry.mode : undefined}
      guidance={guidance}
      guidanceActions={guidance ? guidanceActionsFor("my_progress", session.contactId) : undefined}
      foodQuality={foodQuality && <FoodQualitySection view={foodQuality} target={{ surface: "my_progress", contactId: session.contactId }} />}
    />
  );
}
