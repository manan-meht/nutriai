import type { PaymentProvider, ProviderSubscriptionSnapshot } from "@/lib/billing/provider";

// workspaceOwners: workspace id -> owner_id, looked up by
// processProviderWebhook right before applying a snapshot (see
// webhook-handler.ts) — the entitlements row is guaranteed to already
// exist for Stripe/Razorpay (recordCheckoutIntent runs before checkout),
// but applyProviderSubscriptionSnapshot's ownerId param still has to come
// from somewhere, so this table lookup is real, not incidental.
function makeFakeServiceClient(
  existingEvents: Map<string, { processed_at: string | null }>,
  workspaceOwners: Map<string, string> = new Map([["ws-family-1", "owner-1"], ["ws-1", "owner-1"]]),
  /** Makes the payment_webhook_events insert itself fail, e.g. a column
   * rejecting the value (the RevenueCat enum failure, migration 0042). */
  insertFailure: { code: string; message: string } | null = null
) {
  return {
    from: (table: string) => {
      if (table === "workspaces") {
        return {
          select: () => ({
            eq: (_col: string, workspaceId: string) => ({
              maybeSingle: async () => {
                const ownerId = workspaceOwners.get(workspaceId);
                return { data: ownerId ? { owner_id: ownerId } : null };
              },
            }),
          }),
        };
      }
      if (table !== "payment_webhook_events") throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          eq: (_col: string, provider: string) => ({
            eq: (_col2: string, eventId: string) => ({
              maybeSingle: async () => {
                const key = `${provider}:${eventId}`;
                const existing = existingEvents.get(key);
                return { data: existing ? { id: key, processed_at: existing.processed_at } : null };
              },
            }),
          }),
        }),
        insert: async (row: any) => {
          if (insertFailure) return { error: insertFailure };
          const key = `${row.provider}:${row.provider_event_id}`;
          if (existingEvents.has(key)) return { error: { code: "23505", message: "duplicate key" } };
          existingEvents.set(key, { processed_at: null });
          return { error: null };
        },
        update: (patch: any) => ({
          eq: (_col: string, provider: string) => ({
            eq: (_col2: string, eventId: string) => {
              const key = `${provider}:${eventId}`;
              const existing = existingEvents.get(key);
              if (existing) existingEvents.set(key, { ...existing, processed_at: patch.processed_at });
              return Promise.resolve({ error: null });
            },
          }),
        }),
      };
    },
  };
}

function makeFakeProvider(opts: {
  verifyResult: { valid: boolean; eventId?: string; eventType?: string; payload?: unknown };
  subscriptionSnapshot?: ProviderSubscriptionSnapshot | null;
}): PaymentProvider {
  return {
    name: "stripe",
    createOrRetrieveCustomer: jest.fn(),
    createCheckoutSession: jest.fn(),
    retrieveSubscription: jest.fn().mockResolvedValue(opts.subscriptionSnapshot ?? null),
    findLatestSubscriptionForCustomer: jest.fn().mockResolvedValue(opts.subscriptionSnapshot ?? null),
    cancelSubscription: jest.fn(),
    reactivateSubscription: jest.fn(),
    openBillingPortal: jest.fn(),
    addAdditionalCapacity: jest.fn(),
    verifyWebhookSignature: jest.fn().mockResolvedValue(opts.verifyResult),
  };
}

const baseSnapshot: ProviderSubscriptionSnapshot = {
  providerSubscriptionId: "sub_123",
  providerCustomerId: "cus_123",
  status: "active",
  currentPeriodStart: "2026-01-01T00:00:00.000Z",
  currentPeriodEnd: "2026-02-01T00:00:00.000Z",
  cancelAtPeriodEnd: false,
  cancelledAt: null,
  trialStart: null,
  trialEnd: null,
};

describe("processProviderWebhook", () => {
  afterEach(() => jest.resetModules());

  it("rejects an invalid/unverifiable signature without touching the database", async () => {
    jest.resetModules();
    const events = new Map();
    jest.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => makeFakeServiceClient(events) }));
    jest.doMock("@/lib/entitlements/entitlements", () => ({
      findEntitlementByProviderSubscriptionId: jest.fn(),
      findEntitlementByProviderCustomerId: jest.fn(),
      applyProviderSubscriptionSnapshot: jest.fn(),
    }));
    const { processProviderWebhook } = await import("@/lib/billing/webhook-handler");

    const provider = makeFakeProvider({ verifyResult: { valid: false } });
    const outcome = await processProviderWebhook(provider, "stripe", "{}", "bad-signature");

    expect(outcome).toEqual({ result: "invalid_signature" });
    expect(events.size).toBe(0);
  });

  it("processes a valid event exactly once, applying the entitlement snapshot for the matching workspace/module", async () => {
    jest.resetModules();
    const events = new Map();
    const applySnapshot = jest.fn().mockResolvedValue(undefined);
    jest.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => makeFakeServiceClient(events) }));
    jest.doMock("@/lib/entitlements/entitlements", () => ({
      findEntitlementByProviderSubscriptionId: jest.fn().mockResolvedValue({ workspaceId: "ws-family-1", module: "adults" }),
      findEntitlementByProviderCustomerId: jest.fn(),
      applyProviderSubscriptionSnapshot: applySnapshot,
    }));
    const { processProviderWebhook } = await import("@/lib/billing/webhook-handler");

    const payload = { data: { object: { object: "subscription", id: "sub_123", customer: "cus_123" } } };
    const provider = makeFakeProvider({
      verifyResult: { valid: true, eventId: "evt_1", eventType: "customer.subscription.updated", payload },
      subscriptionSnapshot: baseSnapshot,
    });

    const outcome = await processProviderWebhook(provider, "stripe", JSON.stringify(payload), "sig");

    expect(outcome).toEqual({ result: "processed" });
    expect(applySnapshot).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: "ws-family-1",
      module: "adults",
      provider: "stripe",
      snapshot: baseSnapshot,
      ownerId: "owner-1",
    }));
  });

  it("does not reprocess a duplicate (retried) webhook event", async () => {
    jest.resetModules();
    const events = new Map();
    const applySnapshot = jest.fn().mockResolvedValue(undefined);
    jest.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => makeFakeServiceClient(events) }));
    jest.doMock("@/lib/entitlements/entitlements", () => ({
      findEntitlementByProviderSubscriptionId: jest.fn().mockResolvedValue({ workspaceId: "ws-family-1", module: "adults" }),
      findEntitlementByProviderCustomerId: jest.fn(),
      applyProviderSubscriptionSnapshot: applySnapshot,
    }));
    const { processProviderWebhook } = await import("@/lib/billing/webhook-handler");

    const payload = { data: { object: { object: "subscription", id: "sub_123", customer: "cus_123" } } };
    const provider = makeFakeProvider({
      verifyResult: { valid: true, eventId: "evt_dup", eventType: "customer.subscription.updated", payload },
      subscriptionSnapshot: baseSnapshot,
    });

    const first = await processProviderWebhook(provider, "stripe", JSON.stringify(payload), "sig");
    const second = await processProviderWebhook(provider, "stripe", JSON.stringify(payload), "sig");

    expect(first).toEqual({ result: "processed" });
    expect(second).toEqual({ result: "duplicate" });
    expect(applySnapshot).toHaveBeenCalledTimes(1); // not re-applied on the retry
  });

  it("a Family (adults) webhook event only ever updates the adults entitlement, never gym", async () => {
    jest.resetModules();
    const events = new Map();
    const applySnapshot = jest.fn().mockResolvedValue(undefined);
    jest.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => makeFakeServiceClient(events) }));
    jest.doMock("@/lib/entitlements/entitlements", () => ({
      findEntitlementByProviderSubscriptionId: jest.fn().mockResolvedValue({ workspaceId: "ws-1", module: "adults" }),
      findEntitlementByProviderCustomerId: jest.fn(),
      applyProviderSubscriptionSnapshot: applySnapshot,
    }));
    const { processProviderWebhook } = await import("@/lib/billing/webhook-handler");

    const payload = { data: { object: { object: "subscription", id: "sub_family", customer: "cus_1" } } };
    const provider = makeFakeProvider({
      verifyResult: { valid: true, eventId: "evt_family", eventType: "customer.subscription.updated", payload },
      subscriptionSnapshot: { ...baseSnapshot, providerSubscriptionId: "sub_family" },
    });

    await processProviderWebhook(provider, "stripe", JSON.stringify(payload), "sig");

    const call = applySnapshot.mock.calls[0][0];
    expect(call.module).toBe("adults");
    expect(call.module).not.toBe("gym");
  });

  it("ignores a valid event when no matching entitlement can be found (no data corruption)", async () => {
    jest.resetModules();
    const events = new Map();
    const applySnapshot = jest.fn();
    jest.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => makeFakeServiceClient(events) }));
    jest.doMock("@/lib/entitlements/entitlements", () => ({
      findEntitlementByProviderSubscriptionId: jest.fn().mockResolvedValue(null),
      findEntitlementByProviderCustomerId: jest.fn().mockResolvedValue(null),
      applyProviderSubscriptionSnapshot: applySnapshot,
    }));
    const { processProviderWebhook } = await import("@/lib/billing/webhook-handler");

    const payload = { data: { object: { object: "subscription", id: "sub_orphan", customer: "cus_orphan" } } };
    const provider = makeFakeProvider({
      verifyResult: { valid: true, eventId: "evt_orphan", eventType: "customer.subscription.updated", payload },
    });

    const outcome = await processProviderWebhook(provider, "stripe", JSON.stringify(payload), "sig");

    expect(outcome).toEqual({ result: "ignored", reason: expect.any(String) });
    expect(applySnapshot).not.toHaveBeenCalled();
  });

  describe("failures are errors, never a silent 200", () => {
    const payload = { data: { object: { object: "subscription", id: "sub_123", customer: "cus_123" } } };

    function setUp(opts: {
      insertFailure?: { code: string; message: string };
      applySnapshot?: jest.Mock;
    } = {}) {
      jest.resetModules();
      const events = new Map<string, { processed_at: string | null }>();
      const applySnapshot = opts.applySnapshot ?? jest.fn().mockResolvedValue(undefined);
      jest.doMock("@/lib/supabase/server", () => ({
        createServiceClient: () => makeFakeServiceClient(events, undefined, opts.insertFailure ?? null),
      }));
      jest.doMock("@/lib/entitlements/entitlements", () => ({
        findEntitlementByProviderSubscriptionId: jest.fn().mockResolvedValue({ workspaceId: "ws-family-1", module: "adults" }),
        findEntitlementByProviderCustomerId: jest.fn(),
        applyProviderSubscriptionSnapshot: applySnapshot,
      }));
      return { events, applySnapshot };
    }

    const verifyResult = (eventId: string) => ({ valid: true, eventId, eventType: "customer.subscription.updated", payload });

    it("returns an error, not 'duplicate', when the event can't be recorded", async () => {
      const { applySnapshot } = setUp({
        insertFailure: { code: "22P02", message: 'invalid input value for enum payment_provider: "stripe"' },
      });
      const { processProviderWebhook } = await import("@/lib/billing/webhook-handler");
      const provider = makeFakeProvider({ verifyResult: verifyResult("evt_unsaved"), subscriptionSnapshot: baseSnapshot });

      const outcome = await processProviderWebhook(provider, "stripe", JSON.stringify(payload), "sig");

      expect(outcome).toEqual({ result: "error", reason: expect.any(String) });
      expect(applySnapshot).not.toHaveBeenCalled();
    });

    it("still treats a unique violation on insert as a duplicate (a concurrent delivery recorded it)", async () => {
      const { applySnapshot } = setUp({ insertFailure: { code: "23505", message: "duplicate key value" } });
      const { processProviderWebhook } = await import("@/lib/billing/webhook-handler");
      const provider = makeFakeProvider({ verifyResult: verifyResult("evt_race"), subscriptionSnapshot: baseSnapshot });

      const outcome = await processProviderWebhook(provider, "stripe", JSON.stringify(payload), "sig");

      expect(outcome).toEqual({ result: "duplicate" });
      expect(applySnapshot).not.toHaveBeenCalled();
    });

    it("leaves the event unprocessed when the subscription lookup fails, so the provider's retry applies it", async () => {
      const { events, applySnapshot } = setUp();
      const { processProviderWebhook } = await import("@/lib/billing/webhook-handler");
      const provider = makeFakeProvider({ verifyResult: verifyResult("evt_lookup"), subscriptionSnapshot: baseSnapshot });
      (provider.retrieveSubscription as jest.Mock).mockResolvedValueOnce(null);

      const first = await processProviderWebhook(provider, "stripe", JSON.stringify(payload), "sig");
      expect(first).toEqual({ result: "error", reason: expect.any(String) });
      expect(events.get("stripe:evt_lookup")).toEqual({ processed_at: null });
      expect(applySnapshot).not.toHaveBeenCalled();

      const retry = await processProviderWebhook(provider, "stripe", JSON.stringify(payload), "sig");
      expect(retry).toEqual({ result: "processed" });
      expect(applySnapshot).toHaveBeenCalledTimes(1);
    });

    it("leaves the event unprocessed when saving the subscription fails, so the provider's retry applies it", async () => {
      const applySnapshot = jest.fn()
        .mockRejectedValueOnce(new Error("Failed to apply subscription snapshot: connection reset"))
        .mockResolvedValueOnce(undefined);
      const { events } = setUp({ applySnapshot });
      const { processProviderWebhook } = await import("@/lib/billing/webhook-handler");
      const provider = makeFakeProvider({ verifyResult: verifyResult("evt_save"), subscriptionSnapshot: baseSnapshot });

      const first = await processProviderWebhook(provider, "stripe", JSON.stringify(payload), "sig");
      expect(first).toEqual({ result: "error", reason: expect.any(String) });
      expect(events.get("stripe:evt_save")).toEqual({ processed_at: null });

      const retry = await processProviderWebhook(provider, "stripe", JSON.stringify(payload), "sig");
      expect(retry).toEqual({ result: "processed" });
      expect(events.get("stripe:evt_save")?.processed_at).toEqual(expect.any(String));
      expect(applySnapshot).toHaveBeenCalledTimes(2);
    });
  });
});

describe("Razorpay webhooks", () => {
  const SECRET = "test_razorpay_webhook_secret";

  // Shaped like Razorpay's documented subscription.activated sample. Note
  // there is no top-level id: the event id travels only in the
  // X-Razorpay-Event-Id header.
  const razorpayEvent = {
    entity: "event",
    account_id: "acc_TEST",
    event: "subscription.activated",
    contains: ["subscription"],
    payload: {
      subscription: {
        entity: {
          id: "sub_RZP1",
          customer_id: "cust_RZP1",
          status: "active",
          notes: { tistra_workspace_id: "ws-family-1", tistra_owner_id: "owner-1", tistra_module: "adults" },
        },
      },
    },
    created_at: 1792600000,
  };

  async function sign(body: string, secret = SECRET): Promise<string> {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
    return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  beforeEach(() => {
    process.env.RAZORPAY_WEBHOOK_SECRET = SECRET;
  });
  afterEach(() => {
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    jest.resetModules();
  });

  it("accepts a correctly signed event and takes its id from the x-razorpay-event-id header", async () => {
    const { razorpayProvider } = await import("@/lib/billing/providers/razorpay-provider");
    const body = JSON.stringify(razorpayEvent);

    const result = await razorpayProvider.verifyWebhookSignature(body, await sign(body), "evt_HDR1");

    expect(result).toMatchObject({ valid: true, eventId: "evt_HDR1", eventType: "subscription.activated" });
  });

  it("rejects a body signed with a different secret", async () => {
    const { razorpayProvider } = await import("@/lib/billing/providers/razorpay-provider");
    const body = JSON.stringify(razorpayEvent);

    const result = await razorpayProvider.verifyWebhookSignature(body, await sign(body, "some_other_secret"), "evt_HDR1");

    expect(result.valid).toBe(false);
  });

  it("derives a stable id from the signed body if the event-id header is ever missing", async () => {
    const { razorpayProvider } = await import("@/lib/billing/providers/razorpay-provider");
    const body = JSON.stringify(razorpayEvent);

    const result = await razorpayProvider.verifyWebhookSignature(body, await sign(body), null);

    expect(result).toMatchObject({ valid: true, eventId: "subscription.activated:sub_RZP1:1792600000" });
  });

  it("processes a real-shaped event end to end and treats Razorpay's retry as a duplicate", async () => {
    jest.resetModules();
    const events = new Map();
    const applySnapshot = jest.fn().mockResolvedValue(undefined);
    jest.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => makeFakeServiceClient(events) }));
    jest.doMock("@/lib/entitlements/entitlements", () => ({
      // First event for a new subscription: nothing is linked to it yet, so
      // the workspace has to come from the subscription's notes.
      findEntitlementByProviderSubscriptionId: jest.fn().mockResolvedValue(null),
      findEntitlementByProviderCustomerId: jest.fn().mockResolvedValue(null),
      applyProviderSubscriptionSnapshot: applySnapshot,
    }));
    const { processProviderWebhook } = await import("@/lib/billing/webhook-handler");
    const { razorpayProvider } = await import("@/lib/billing/providers/razorpay-provider");
    // Real signature check; only the call back to Razorpay's API is faked.
    const provider: PaymentProvider = {
      ...razorpayProvider,
      retrieveSubscription: jest.fn().mockResolvedValue({ ...baseSnapshot, providerSubscriptionId: "sub_RZP1" }),
    };
    const body = JSON.stringify(razorpayEvent);
    const signature = await sign(body);

    const first = await processProviderWebhook(provider, "razorpay", body, signature, "evt_HDR1");
    const retry = await processProviderWebhook(provider, "razorpay", body, signature, "evt_HDR1");

    expect(first).toEqual({ result: "processed" });
    expect(retry).toEqual({ result: "duplicate" });
    expect(events.has("razorpay:evt_HDR1")).toBe(true);
    expect(applySnapshot).toHaveBeenCalledTimes(1);
    expect(applySnapshot).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: "ws-family-1",
      module: "adults",
      provider: "razorpay",
      ownerId: "owner-1",
    }));
  });
});
