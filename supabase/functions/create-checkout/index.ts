// Signed-in client. Builds a Stripe Checkout page for their unpaid, priced orders and
// returns its address. Prices always come from the database, never from the browser.
import { admin, caller, cors, json, stripe, stripeKey } from "../_shared/stripe.ts";

const PLACE: Record<string, string> = { pre: "Pre-roll", mid1: "Mid-roll 1", mid2: "Mid-roll 2", mid3: "Mid-roll 3", post: "Post-roll" };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const who = await caller(req);
    if (!who) return json({ error: "Please sign in first." }, 401);
    const key = await stripeKey();
    if (!key) return json({ error: "Card payments aren't set up yet. Scott will send you a payment link." }, 400);
    const { booking_ids, return_to } = await req.json();
    const ids = (Array.isArray(booking_ids) ? booking_ids : []).slice(0, 50);
    const db = admin();
    const { data: rows } = await db.from("bookings").select("*").in("id", ids).eq("client_id", who.user.id).in("status", ["pending", "approved"]);
    const due = (rows || []).filter((b) => Number(b.amount) > 0);
    if (!due.length) return json({ error: "There's nothing to pay for right now." }, 400);

    const name = (b: any) =>
      b.kind === "store" ? (String(b.notes || "").split("\n").filter((l: string) => !l.startsWith("Ship to")).join(", ") || "Herd Report hats")
      : b.kind === "ad" ? `${PLACE[b.placement] || "Episode"} ad · ${(b.episode_dates || []).length} episode(s)`
      : `Herd Report ${b.kind || "sponsorship"}`;
    const line_items: Record<string, unknown> = {};
    due.forEach((b, i) => {
      line_items[i] = { quantity: 1, price_data: { currency: "usd", unit_amount: Math.round(Number(b.amount) * 100), product_data: { name: name(b).slice(0, 250) } } };
    });
    // Only send people back to this site.
    const base = /^https:\/\/[a-z0-9.-]+(\/[\w./-]*)?$/i.test(return_to || "") ? String(return_to).replace(/\/?$/, "/") : `${req.headers.get("origin") || ""}/`;
    const session = await stripe(key, "POST", "checkout/sessions", {
      mode: "payment",
      customer_email: who.user.email,
      line_items,
      success_url: `${base}account.html?paid=1`,
      cancel_url: `${base}account.html?canceled=1`,
      metadata: { booking_ids: due.map((b) => b.id).join(","), client_id: who.user.id },
      payment_intent_data: { metadata: { booking_ids: due.map((b) => b.id).join(",") } },
    });
    await db.from("bookings").update({ stripe_session_id: session.id }).in("id", due.map((b) => b.id));
    return json({ url: session.url });
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
