import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import process from "node:process";

const ttl = 1800;
const authUrl = "https://api.davveroo.it/api/auth/login";
const price = 9990;
const stripeBase = "https://api.stripe.com/v1/checkout/sessions";
const unit = (value) => createHash("sha256").update(value).digest("base64url");

function config(env) {
  try {
    const { EXPOPAY_CUSTOMER_ORIGIN: origin, EXPOPAY_CUSTOMER_SESSION_SECRET: secret } = env;
    const url = new URL(origin);
    const local = !env.VERCEL && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.origin !== origin || (!local && url.protocol !== "https:") || !/^[0-9a-f]{64}$/.test(secret || "") ||
        secret === env.EXPOPAY_ADMIN_SESSION_SECRET || secret === env.EXPOPAY_ADMIN_ACCESS_CODE) return;
    const stripe = env.STRIPE_SECRET_KEY || "";
    return { origin, secret, name: local ? "expopay_customer_local" : "__Host-expopay_customer", local,
      stripe: /^(sk|rk)_test_[a-zA-Z0-9]+$/.test(stripe) ? stripe : "" };
  } catch { return undefined; }
}

const sign = (cfg, value) => createHmac("sha256", Buffer.from(cfg.secret, "hex"))
  .update("expopay-customer:" + cfg.origin + ":" + value).digest("base64url");

function getSession(req, cfg, now) {
  const prefix = cfg.name + "=";
  const token = (req.headers.cookie || "").split(/;\s*/).find((item) => item.startsWith(prefix))?.slice(prefix.length);
  const match = /^(\d{10,13})\.([\w-]{43})\.([a-f0-9]{32})\.([\w-]{43})$/.exec(token || "");
  if (!match) return;
  const [, exp, sub, nonce, sig] = match;
  const remain = Number(exp) - Math.floor(now() / 1000);
  if (remain <= 0 || remain > ttl || !timingSafeEqual(Buffer.from(sig), Buffer.from(sign(cfg, `${exp}.${sub}.${nonce}`)))) return;
  return { sub, nonce };
}
const makeCookie = (cfg, value, maxAge) => `${cfg.name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${cfg.local ? "" : "; Secure"}`;

function json(res, status, value) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(value));
}

const readJson = (request, url, options = {}) => request(url, { ...options, redirect: "error", signal: AbortSignal.timeout(8000) });
const authErrors = {
  email_not_verified: "Conferma l’email nel messaggio di registrazione Davveroo, poi riprova.",
};

function checkoutUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://checkout.stripe.com" && url.pathname.startsWith("/c/pay/cs_test_") ? url.href : null;
  } catch { return null; }
}

export function createCustomerPortal({ env = process.env, request = globalThis.fetch, now = Date.now } = {}) {
  return async (req, res) => {
    res.removeHeader("Access-Control-Allow-Origin");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const cfg = config(env);
    if (!cfg) return json(res, 503, { error: "Accesso cliente non ancora configurato in questa anteprima." });

    const session = getSession(req, cfg, now);
    if (req.method === "GET") return session
      ? json(res, 200, { checkoutEnabled: Boolean(cfg.stripe), amountCents: price })
      : json(res, 401, { error: "Accedi per continuare." });
    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return json(res, 405, { error: "Metodo non consentito." });
    }
    if (req.headers.origin !== cfg.origin || !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
      return json(res, 403, { error: "Richiesta non consentita." });
    }
    if (Number(req.headers["content-length"] || 0) > 4096) return json(res, 413, { error: "Richiesta troppo grande." });
    let body;
    try { body = typeof req.body === "string" ? JSON.parse(req.body) : req.body; }
    catch { return json(res, 400, { error: "Richiesta non valida." }); }
    if (!body || typeof body !== "object") return json(res, 400, { error: "Richiesta non valida." });

    try {
      if (body.action === "logout") {
        res.setHeader("Set-Cookie", makeCookie(cfg, "", 0));
        return json(res, 200, { ok: true });
      }
      if (body.action === "login") {
        const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        const password = typeof body.password === "string" ? body.password : "";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !password || password.length > 256)
          return json(res, 400, { error: "Inserisci email e password del tuo account Davveroo." });
        const upstream = await readJson(request, authUrl, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }),
        });
        const data = await upstream.json();
        if (upstream.status >= 500) throw new Error();
        if (upstream.status === 429) return json(res, 429, { error: "Troppi tentativi. Riprova tra poco." });
        if (!upstream.ok || data?.ok !== true) return json(res, 401, { error: authErrors[data?.error] || "Email o password non valide." });
        const id = data?.user?.id;
        if (!(typeof id === "string" || Number.isSafeInteger(id)) || !String(id).trim() ||
            !Array.isArray(data?.user?.roles) || !data.user.roles.includes("customer")) {
          return json(res, 403, { error: "Serve un account cliente Davveroo." });
        }
        const value = `${Math.floor(now() / 1000) + ttl}.${unit(String(id))}.${randomBytes(16).toString("hex")}`;
        res.setHeader("Set-Cookie", makeCookie(cfg, `${value}.${sign(cfg, value)}`, ttl));
        return json(res, 200, { ok: true });
      }
      if (!session) return json(res, 401, { error: "Accedi per continuare." });
      if (!cfg.stripe) return json(res, 503, { error: "Stripe di test non configurato." });
      const headers = { Authorization: `Bearer ${cfg.stripe}` };
      if (body.action === "checkout") {
        if (body.confirmed !== true) return json(res, 400, { error: "Conferma che vuoi aprire il checkout di prova." });
        const fields = new URLSearchParams({
          mode: "payment",
          locale: "it",
          billing_address_collection: "required",
          "payment_method_types[0]": "klarna",
          "line_items[0][price_data][currency]": "eur",
          "line_items[0][price_data][product_data][name]": "ExpoPay • Ordine di prova",
          "line_items[0][price_data][unit_amount]": String(price),
          "line_items[0][quantity]": "1",
          client_reference_id: session.sub,
          "metadata[source]": "expopay-customer-test",
          success_url: `${cfg.origin}/clienti?esito=ritorno&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${cfg.origin}/clienti?esito=annullato`,
        });
        const upstream = await readJson(request, stripeBase, { method: "POST",
          headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `expopay-demo-${session.nonce}` },
          body: fields });
        const data = await upstream.json();
        const url = checkoutUrl(data?.url);
        if (!upstream.ok || data?.livemode !== false || !url) throw new Error();
        return json(res, 200, { url });
      }
      if (body.action === "status") {
        if (typeof body.sessionId !== "string" || !/^cs_test_[a-zA-Z0-9]{10,150}$/.test(body.sessionId))
          return json(res, 400, { error: "Riferimento checkout di test non valido." });
        const upstream = await readJson(request, `${stripeBase}/${body.sessionId}`, { headers });
        const data = await upstream.json();
        if (upstream.status === 404 || (upstream.ok && (data?.livemode !== false ||
            data?.client_reference_id !== session.sub || data?.metadata?.source !== "expopay-customer-test"))) {
          return json(res, 404, { error: "Checkout di test non trovato per questo account." });
        }
        if (!upstream.ok) throw new Error();
        return json(res, 200, { paid: data.payment_status === "paid" });
      }
      return json(res, 400, { error: "Azione non valida." });
    } catch {
      return json(res, 502, { error: "Il servizio non ha confermato l’operazione. Riprova tra poco." });
    }
  };
}

export default createCustomerPortal();
