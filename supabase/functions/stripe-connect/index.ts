// Admin only. Checks Scott's Stripe keys with Stripe, stores the secret key privately,
// creates the webhook that tells the site when an order is paid, and publishes a
// safe status (no secrets) for the admin screen.
import { admin, caller, cors, json, stripe } from "../_shared/stripe.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const who = await caller(req);
    if (!who || who.profile.role !== "admin") return json({ error: "Only the Herd Report admin can do this." }, 403);
    const { action, publishable_key, secret_key } = await req.json();
    const db = admin();
    const priv = db.schema("private").from("stripe_config");

    if (action === "disconnect") {
      const { data: cfg } = await priv.select("*").eq("id", 1).maybeSingle();
      if (cfg?.secret_key && cfg?.webhook_id) {
        try { await stripe(cfg.secret_key, "DELETE", `webhook_endpoints/${cfg.webhook_id}`); } catch (_) { /* already gone */ }
      }
      await priv.delete().eq("id", 1);
      const status = { connected: false };
      await db.from("settings").upsert({ key: "payments", value: status });
      return json(status);
    }

    if (!/^pk_(test|live)_/.test(publishable_key || "")) return json({ error: "That publishable key should start with pk_live_ or pk_test_." }, 400);
    if (!/^(sk|rk)_(test|live)_/.test(secret_key || "")) return json({ error: "That secret key should start with sk_live_, sk_test_ or rk_live_." }, 400);
    const mode = secret_key.includes("_live_") ? "live" : "test";
    if (!publishable_key.includes(`_${mode}_`)) return json({ error: "Your two keys are from different modes. Use both live keys or both test keys." }, 400);

    // Proves the key works and gets the business name to show in the admin.
    const acct = await stripe(secret_key, "GET", "account");

    // Replace any earlier webhook, then create one pointing at this project.
    const { data: old } = await priv.select("*").eq("id", 1).maybeSingle();
    if (old?.secret_key && old?.webhook_id) {
      try { await stripe(old.secret_key, "DELETE", `webhook_endpoints/${old.webhook_id}`); } catch (_) { /* ignore */ }
    }
    const hook = await stripe(secret_key, "POST", "webhook_endpoints", {
      url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/stripe-webhook`,
      enabled_events: { 0: "checkout.session.completed", 1: "checkout.session.async_payment_succeeded", 2: "charge.refunded" },
      description: "Herd Report website orders",
    });

    await priv.upsert({ id: 1, secret_key, webhook_id: hook.id, webhook_secret: hook.secret, account_id: acct.id, mode, updated_at: new Date().toISOString() });
    const status = {
      connected: true, mode, publishable_key,
      account_name: acct.settings?.dashboard?.display_name || acct.business_profile?.name || acct.email || "Stripe account",
      key_hint: "…" + secret_key.slice(-4), connected_at: new Date().toISOString(),
      charges_enabled: !!acct.charges_enabled,
    };
    await db.from("settings").upsert({ key: "payments", value: status });
    return json(status);
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
});
