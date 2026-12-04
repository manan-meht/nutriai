
import { NextRequest, NextResponse } from "next/server";
import { razorpayProvider } from "@/lib/billing/providers/razorpay-provider";
import { processProviderWebhook, type WebhookOutcome } from "@/lib/billing/webhook-handler";

// Razorpay signs the raw request body with HMAC-SHA256 — never call
// request.json() before verifying.
export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-razorpay-signature");
  // Razorpay's event id is only in this header — the body has none.
  const eventId = request.headers.get("x-razorpay-event-id");

  const outcome = await processProviderWebhook(razorpayProvider, "razorpay", rawBody, signature, eventId).catch((err): WebhookOutcome => {
    console.error("[razorpay webhook] processing error:", err instanceof Error ? err.message : err);
    return { result: "error", reason: "internal error" };
  });

  if (outcome.result === "invalid_signature") {
    return new NextResponse("Invalid signature", { status: 400 });
  }

  // 500 so Razorpay retries an event that couldn't be recorded or applied.
  // A 200 here would mean an India subscription that never activates, since
  // nothing else syncs a Razorpay checkout (see findLatestSubscriptionForCustomer).
  if (outcome.result === "error") {
    return NextResponse.json({ received: false, error: outcome.reason }, { status: 500 });
  }

  return NextResponse.json({ received: true, result: outcome.result });
}
