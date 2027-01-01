
import { redirect, notFound } from "next/navigation";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getClientDetails, generateClientAccessCodeAction, regenerateClientAccessCodeAction, revokeClientAccessCodeAction } from "../../actions";
import { ClientDashboard } from "@/components/gym/dashboard/ClientDashboard";
import { AccessCodeCard } from "@/components/shared/dashboard/AccessCodeCard";
import { FoodQualitySection } from "@/components/food-quality/FoodQualitySection";
import { foodQualityForPage } from "@/lib/food-quality/view";
import { guidanceActionsFor } from "@/lib/guidance/bound-actions";
import { loadGuidanceDashboard, loadGuidanceEntry } from "@/lib/guidance/view";

export default async function ClientPage({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?product=coach");

  const details = await getClientDetails(clientId);
  if (!details) notFound();
  // getClientDetails returning a client is the ownership check (trainer_id),
  // so the entry, which carries only the mode, is safe to load for it.
  const guidanceHref = `/gym/dashboard/clients/${clientId}/guidance`;
  const [guidanceEntry, guidance, foodQuality] = await Promise.all([
    loadGuidanceEntry(createServiceClient(), clientId, "gym"),
    loadGuidanceDashboard(createServiceClient(), { contactId: clientId, contactType: "gym" }),
    foodQualityForPage(createServiceClient(), { contactId: clientId, contactType: "gym", actor: { kind: "caregiver", profileId: user.id } }),
  ]);

  const accessCodeCard = (
    <AccessCodeCard
      personName={details.client.fullName}
      onGenerate={generateClientAccessCodeAction.bind(null, clientId)}
      onRegenerate={regenerateClientAccessCodeAction.bind(null, clientId)}
      onRevoke={revokeClientAccessCodeAction.bind(null, clientId)}
      guidance={!!guidance}
    />
  );

  return (
    <>
      <ClientDashboard
        {...details}
        guidance={guidance}
        guidanceActions={guidance ? guidanceActionsFor("coach", clientId) : undefined}
        guidanceHref={guidanceHref}
        guidanceFooter={accessCodeCard}
        foodQuality={foodQuality && <FoodQualitySection view={foodQuality} target={{ surface: "coach", contactId: clientId }} />}
        // Coach clients only have Guidance, so until it's set up, setting it
        // up leads the page. Shown only where Guidance is offered at all.
        guidanceSetup={
          guidanceEntry.visible && guidanceEntry.mode === "tracking"
            ? { href: guidanceHref, personName: details.client.fullName.split(" ")[0] }
            : undefined
        }
      />
      {/* In Guidance, the Guidance screen carries it (guidanceFooter). */}
      {!guidance && <div className="max-w-3xl mx-auto px-4 pt-6 pb-8 space-y-6">{accessCodeCard}</div>}
    </>
  );
}
