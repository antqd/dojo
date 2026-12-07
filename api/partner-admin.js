import { Buffer } from "node:buffer";
import process from "node:process";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const sessionSeconds = 3600;
const source = "expopay-dojo";
const sha = (text) => createHash("sha256").update(text).digest();
const equals = (a, b) => timingSafeEqual(sha(a), sha(b));

function settings(env) {
  try {
    const url = new URL(env.EXPOPAY_ADMIN_ORIGIN);
    const local = !env.VERCEL && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if ((!local && url.protocol !== "https:") || url.origin !== env.EXPOPAY_ADMIN_ORIGIN) return;
    const { EXPOPAY_ADMIN_ACCESS_CODE: code, EXPOPAY_ADMIN_SESSION_SECRET: secret } = env;
    if (!/^[0-9a-f]{64}$/.test(code ?? "") || !/^[0-9a-f]{64}$/.test(secret ?? "") || code === secret) return;
    const key = (env.STRIPE_SECRET_KEY || "").trim();
    return { origin: url.origin, local, code, secret, stripeKey: /^(sk|rk)_test_[a-zA-Z0-9]+$/.test(key) ? key : "" };
  } catch {
    return undefined;
  }
}

function signed(data, cfg) {
  return createHmac("sha256", Buffer.from(cfg.secret, "hex"))
    .update(cfg.origin + ":" + cfg.code + ":" + data).digest("base64url");
}

const cookieName = (cfg) => cfg.local ? "expopay_admin_local" : "__Host-expopay_admin";

function cookie(cfg, value, age) {
  return `${cookieName(cfg)}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict${cfg.local ? "" : "; Secure"}`;
}

function authenticated(req, cfg, now) {
  const name = cookieName(cfg) + "=";
  const token = (req.headers.cookie || "").split(/;\s*/).find((part) => part.startsWith(name))?.slice(name.length);
  const match = /^(\d{10,13})\.([a-z0-9]{32})\.([a-zA-Z0-9_-]{43})$/.exec(token ?? "");
  if (!match) return false;
  const [, exp, nonce, tag] = match;
  const remaining = Number(exp) - Math.floor(now() / 1000);
  return remaining > 0 && remaining <= sessionSeconds && equals(tag, signed(`${exp}.${nonce}`, cfg));
}

function response(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

const partnerKey = (email) => sha(source + ":" + email).toString("hex");
const partnerSummary = (account) => ({
  id: account.id,
  name: account.metadata?.expopay_partner_name || account.business_profile?.name || "",
  email: account.email || "",
  country: account.country || "",
  status: account.charges_enabled && account.payouts_enabled ? "active" : account.details_submitted ? "verification" : "pending",
});

async function stripeFetch(request, key, path, options = {}) {
  const result = await request(`https://api.stripe.com/v1/${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${key}`, ...(options.headers || {}) },
    redirect: "error",
    signal: AbortSignal.timeout(6000),
  });
  const data = await result.json();
  if (!result.ok || !data || typeof data !== "object") throw new Error("Stripe request did not succeed");
  return data;
}

async function listPartners(request, key) {
  const partners = [];
  let cursor;
  for (let page = 0; page < 10; page++) {
    const query = new URLSearchParams({ limit: "100" });
    if (cursor) query.set("starting_after", cursor);
    const results = await stripeFetch(request, key, `accounts?${query}`);
    if (!Array.isArray(results.data)) throw new Error("Invalid Stripe list");
    for (const account of results.data) {
      if (account.metadata?.expopay_source === source) partners.push(account);
    }
    if (!results.has_more) return partners;
    const next = results.data.at(-1)?.id;
    if (!next || next === cursor) break;
    cursor = next;
  }
  throw new Error("Stripe account list exceeded the admin limit");
}

export function createPartnerAdmin({ env = process.env, request = globalThis.fetch, now = Date.now } = {}) {
  return async function handler(req, res) {
    res.removeHeader("Access-Control-Allow-Origin");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    const cfg = settings(env);
    if (!cfg) return response(res, 503, { error: "Area riservata non ancora configurata." });
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return response(res, 405, { error: "Metodo non consentito." });
    }
    let body;
    if (req.method === "POST") {
      if (req.headers.origin !== cfg.origin || !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
        return response(res, 403, { error: "Richiesta non consentita." });
      }
      if (Number(req.headers["content-length"] || 0) > 4096) return response(res, 413, { error: "Richiesta troppo grande." });
      try {
        body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
      } catch {
        return response(res, 400, { error: "Richiesta non valida." });
      }
      if (!body || typeof body !== "object") return response(res, 400, { error: "Richiesta non valida." });
      if (body.action === "login") {
        if (typeof body.code !== "string" || !/^[0-9a-f]{64}$/.test(body.code) || !equals(body.code, cfg.code)) {
          return response(res, 401, { error: "Codice di accesso non valido." });
        }
        const data = `${Math.floor(now() / 1000) + sessionSeconds}.${randomBytes(16).toString("hex")}`;
        res.setHeader("Set-Cookie", cookie(cfg, `${data}.${signed(data, cfg)}`, sessionSeconds));
        return response(res, 200, { ok: true });
      }
      if (body.action === "logout") {
        res.setHeader("Set-Cookie", cookie(cfg, "", 0));
        return response(res, 200, { ok: true });
      }
    }

    if (!authenticated(req, cfg, now)) return response(res, 401, { error: "Accedi per continuare." });
    if (!cfg.stripeKey) {
      return req.method === "GET"
        ? response(res, 200, { configured: false, partners: [] })
        : response(res, 503, { error: "Configura una chiave Stripe di test sul server." });
    }

    try {
      if (req.method === "GET") {
        const partners = await listPartners(request, cfg.stripeKey);
        return response(res, 200, { configured: true, partners: partners.map(partnerSummary) });
      }
      if (body.action !== "create") return response(res, 400, { error: "Azione non valida." });
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (name.length < 2 || name.length > 120 || [...name].some((char) => char.charCodeAt(0) < 32) ||
          email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return response(res, 400, { error: "Inserisci ragione sociale ed email valide." });
      }
      if (body.confirmed !== true) return response(res, 400, { error: "Conferma la creazione del conto di test." });

      const key = partnerKey(email);
      const current = await listPartners(request, cfg.stripeKey);
      const existing = current.find((account) => account.metadata?.expopay_partner_key === key);
      if (existing) return response(res, 200, { partner: partnerSummary(existing), existing: true });

      const form = new URLSearchParams({
        type: "express",
        country: "IT",
        email,
        "business_profile[name]": name,
        "metadata[expopay_source]": source,
        "metadata[expopay_partner_key]": key,
        "metadata[expopay_partner_name]": name,
      });
      const account = await stripeFetch(request, cfg.stripeKey, "accounts", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `${source}-${key}` },
        body: form,
      });
      if (!/^acct_[a-zA-Z0-9]+$/.test(account.id ?? "")) throw new Error("Invalid Stripe account");
      return response(res, 201, { partner: partnerSummary(account), existing: false });
    } catch {
      return response(res, 502, { error: "Stripe non ha confermato l’operazione. Aggiorna l’elenco prima di riprovare." });
    }
  };
}

export default createPartnerAdmin();
