// Called by Stripe (not by browsers). Verifies Stripe's signature, then marks orders
// paid when checkout finishes, or refunded when a refund is issued from Stripe.
import { admin, json } from "../_shared/stripe.ts";

async function verify(payload: string, header: string, secret: string) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const sigs = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  const t = parts["t"];
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${t}.${payload}`)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.includes(hex);
}

Deno.serve(async (req) => {
  const db = admin();
  const { data: cfg } = await db.schema("private").from("stripe_config").select("webhook_secret").eq("id", 1).maybeSingle();
  const payload = await req.text();
  if (!cfg?.webhook_secret || !(await verify(payload, req.headers.get("stripe-signature") || "", cfg.webhook_secret))) {
    return json({ error: "bad signature" }, 400);
  }
  const ev = JSON.parse(payload);
  const obj = ev.data?.object || {};

  if (ev.type === "checkout.session.completed" || ev.type === "checkout.session.async_payment_succeeded") {
    if (obj.payment_status === "paid") {
      const ids = String(obj.metadata?.booking_ids || "").split(",").filter(Boolean);
      if (ids.length) {
        await db.from("bookings").update({ status: "paid", stripe_payment_intent: obj.payment_intent, paid_at: new Date().toISOString() })
          .in("id", ids).in("status", ["pending", "approved"]);
      }
    }
  }
  if (ev.type === "charge.refunded" && obj.payment_intent) {
    const { data: rows } = await db.from("bookings").select("id, refund, status").eq("stripe_payment_intent", obj.payment_intent);
    for (const b of rows || []) {
      if (b.status === "refund_requested") {
        await db.from("bookings").update({ status: "refunded", refund: { ...(b.refund || {}), refunded_at: new Date().toISOString(), via: "stripe" } }).eq("id", b.id);
      }
    }
  }
  return json({ received: true });
});
