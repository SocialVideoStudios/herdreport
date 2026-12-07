// Shared helpers for the Stripe functions. The Stripe secret key lives only in the
// private.stripe_config table, which browsers can never read.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

export const admin = () =>
  createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// The signed-in user making the request, with their profile (role decides admin access).
export async function caller(req: Request) {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const db = admin();
  const { data } = await db.auth.getUser(token);
  if (!data?.user) return null;
  const { data: profile } = await db.from("profiles").select("*").eq("id", data.user.id).single();
  return profile ? { user: data.user, profile } : null;
}

export async function stripeKey(): Promise<string | null> {
  const { data } = await admin().schema("private").from("stripe_config").select("secret_key").eq("id", 1).maybeSingle();
  return data?.secret_key || null;
}

// Minimal Stripe REST client (form-encoded, nested keys like line_items[0][price_data][currency]).
function enc(obj: Record<string, unknown>, prefix = "", out: string[] = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") enc(v as Record<string, unknown>, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out;
}
export async function stripe(secret: string, method: string, path: string, params?: Record<string, unknown>) {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: params && method !== "GET" ? enc(params).join("&") : undefined,
  });
  const body = await r.json();
  if (!r.ok) throw new Error(body?.error?.message || `Stripe error ${r.status}`);
  return body;
}
