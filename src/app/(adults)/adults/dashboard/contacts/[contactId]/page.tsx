
import { redirect, notFound } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getContactDetails, getFoodPreferences, generateAccessCodeAction, regenerateAccessCodeAction, revokeAccessCodeAction } from "../../actions";
import { ContactDashboard } from "@/components/adults/dashboard/ContactDashboard";
import { FoodPreferencesEditor } from "@/components/adults/FoodPreferencesEditor";
import { AccessCodeCard } from "@/components/shared/dashboard/AccessCodeCard";
import { GuidanceEntryCard } from "@/components/guidance/GuidanceEntryCard";
import { FoodQualitySection } from "@/components/food-quality/FoodQualitySection";
import { foodQualityForPage } from "@/lib/food-quality/view";
import { guidanceActionsFor } from "@/lib/guidance/bound-actions";
import { loadGuidanceDashboard, loadGuidanceEntry } from "@/lib/guidance/view";

export default async function ContactPage({ params }: { params: Promise<{ contactId: string }> }) {
  const { contactId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/adults/login");

  const details = await getContactDetails(contactId);
  if (!details) notFound();
  // getContactDetails returning a contact is the ownership check, so the
  // entry (which carries only the mode) is safe to load for it.
  const [dietaryProfile, guidanceEntry, guidance, foodQuality] = await Promise.all([
    getFoodPreferences(contactId),
    loadGuidanceEntry(createServiceClient(), contactId),
    loadGuidanceDashboard(createServiceClient(), { contactId }),
    foodQualityForPage(createServiceClient(), { contactId, contactType: "adults", actor: { kind: "caregiver", profileId: user.id } }),
  ]);
  const isSelf = details.contact.relationshipType === "self";
  // Never shown for a "self" contact — there's no separate person to share
  // a view-only link with; the caregiver's own login already is that view.
  const accessCodeCard = isSelf ? null : (
    <AccessCodeCard
      personName={details.contact.fullName}
      onGenerate={generateAccessCodeAction.bind(null, contactId)}
      onRegenerate={regenerateAccessCodeAction.bind(null, contactId)}
      onRevoke={revokeAccessCodeAction.bind(null, contactId)}
      dm
      guidance={!!guidance}
    />
  );

  return (
    <>
      <ContactDashboard
        {...details}
        guidance={guidance}
        guidanceActions={guidance ? guidanceActionsFor("account", contactId) : undefined}
        guidanceCanTurnOff
        guidanceSwitch={
          guidanceEntry.visible && guidanceEntry.mode === "tracking"
            ? {
                setupHref: `/adults/dashboard/contacts/${contactId}/guidance`,
                personName: isSelf ? undefined : details.contact.fullName.split(" ")[0],
              }
            : undefined
        }
        guidanceHref={`/adults/dashboard/contacts/${contactId}/guidance`}
        guidanceFooter={accessCodeCard}
        foodQuality={foodQuality && <FoodQualitySection view={foodQuality} target={{ surface: "account", contactId }} />}
      />
      {/* Full-width dark background — a max-w-3xl div alone only colors its
          own constrained column, leaving the page's default white body
          visible at the edges on anything wider than that (and, since this
          is the last thing on the page, "hanging" visibly below
          ContactDashboard's own full-bleed dark background on any viewport
          where this section ends up shorter). */}
      <div className="bg-[var(--color-dashboard-page-bg)]">
      <div className="max-w-3xl mx-auto px-4 pt-6 pb-8 space-y-6">
        {/* The switch at the top of the dashboard is the way in. This card
            remains only for Guidance that's on but paused (its release gate
            closed), as the way to Return to Tracking. */}
        {guidanceEntry.visible && guidanceEntry.mode === "guidance" && !guidance && (
          <GuidanceEntryCard
            href={`/adults/dashboard/contacts/${contactId}/guidance`}
            mode={guidanceEntry.mode}
            personName={isSelf ? undefined : details.contact.fullName}
            dm
          />
        )}
        {/* Once the user has interacted with (saved) a food preference at
            least once, this moves into the Edit Contact modal instead —
            it no longer needs prominent dashboard placement once it's set
            up, and the modal is where the rest of the profile fields live. */}
        {!dietaryProfile.last_updated_at && (
          <FoodPreferencesEditor contactId={contactId} initialProfile={dietaryProfile} />
        )}
        {/* In Guidance, the Guidance screen carries it (guidanceFooter). */}
        {!guidance && accessCodeCard}
      </div>
      </div>
    </>
  );
}
