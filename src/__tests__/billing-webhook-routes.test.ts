// Status codes the Stripe and Razorpay webhook routes answer with. Both
// providers retry only on a non-2xx, so an event that couldn't be recorded
// or applied must come back as 500 — a 200 tells the provider the payment
// was handled when the subscription never activated. The pipeline itself is
// covered in webhook-handler.test.ts; here it is faked.

jest.mock("@/lib/billing/webhook-handler", () => ({ processProviderWebhook: jest.fn() }));
jest.mock("@/lib/billing/providers/stripe-provider", () => ({ stripeProvider: { verifyWebhookSignature: jest.fn() } }));
jest.mock("@/lib/billing/providers/razorpay-provider", () => ({ razorpayProvider: {} }));
jest.mock("@/lib/supabase/server", () => ({ createServiceClient: jest.fn() }));
jest.mock("@/lib/club/payments", () => ({ settleFromCheckoutSession: jest.fn() }));
jest.mock("@/lib/club/pack-purchases", () => ({ settlePackFromCheckoutSession: jest.fn() }));

import { NextRequest } from "next/server";
import { processProviderWebhook } from "@/lib/billing/webhook-handler";
import { POST as stripePOST } from "@/app/api/webhooks/stripe/route";
import { POST as razorpayPOST } from "@/app/api/webhooks/razorpay/route";

const pipeline = processProviderWebhook as jest.Mock;

// A subscription event, so the Stripe route's booking/pack branches pass it
// straight through to the subscription pipeline.
const body = JSON.stringify({ id: "evt_1", type: "customer.subscription.updated", data: { object: { object: "subscription" } } });

const routes = [
  {
    name: "stripe",
    POST: stripePOST,
    request: () => new NextRequest("https://example.com/api/webhooks/stripe", {
      method: "POST",
      body,
      headers: { "stripe-signature": "t=1,v1=abc" },
    }),
  },
  {
    name: "razorpay",
    POST: razorpayPOST,
    request: () => new NextRequest("https://example.com/api/webhooks/razorpay", {
      method: "POST",
      body,
      headers: { "x-razorpay-signature": "abc", "x-razorpay-event-id": "evt_1" },
    }),
  },
];

describe.each(routes)("$name webhook route", ({ POST, request }) => {
  beforeEach(() => {
    pipeline.mockReset();
    jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it("answers 500 when the event couldn't be recorded or applied, so the provider retries", async () => {
    pipeline.mockResolvedValue({ result: "error", reason: "could not record event" });

    const res = await POST(request());

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ received: false, error: "could not record event" });
  });

  it("answers 500 when processing throws", async () => {
    pipeline.mockRejectedValue(new Error("Failed to apply subscription snapshot: timeout"));

    const res = await POST(request());

    expect(res.status).toBe(500);
  });

  it("answers 400 to a bad signature", async () => {
    pipeline.mockResolvedValue({ result: "invalid_signature" });

    const res = await POST(request());

    expect(res.status).toBe(400);
  });

  it.each(["processed", "duplicate", "ignored"])("answers 200 when the event is %s", async (result) => {
    pipeline.mockResolvedValue(result === "ignored" ? { result, reason: "not ours" } : { result });

    const res = await POST(request());

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, result });
  });
});
