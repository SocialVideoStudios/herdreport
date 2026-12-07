// Admin only. Sends a refund back to the customer's card through Stripe (order total
// minus the $50 fee for ads, unless a different amount was recorded on the request).
import { admin, caller, cors, json, stripe, stripeKey } from "../_shared/stripe.ts";

const FEE = 50;
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const who = await caller(req);
    if (!who || who.profile.role !== "admin") return json({ error: "Only the Herd Report admin can do this." }, 403);
    const { booking_id } = await req.json();
    const db = admin();
    const { data: b } = await db.from("bookings").select("*").eq("id", booking_id).single();
    if (!b) return json({ error: "Order not found." }, 404);
    const amount = Number(b.refund?.amount ?? Math.max(0, Number(b.amount || 0) - FEE));
    const key = await stripeKey();
    let via = "manual", refundId = null;
    if (key && b.stripe_payment_intent && amount > 0) {
      const r = await stripe(key, "POST", "refunds", { payment_intent: b.stripe_payment_intent, amount: Math.round(amount * 100), reason: "requested_by_customer" });
      via = "stripe"; refundId = r.id;
    }
    const { data: nb, error } = await db.from("bookings")
      .update({ status: "refunded", refund: { ...(b.refund || {}), amount, refunded_at: new Date().toISOString(), via, stripe_refund_id: refundId } })
      .eq("id", booking_id).select().single();
    if (error) throw error;
    return json(nb);
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
