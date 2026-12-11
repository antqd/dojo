import { eligibleConnect, liveConfig, livePayment, liveCheckoutUrl, liveSessionPattern } from "../server/expopay-klarna-live.js";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import process from "node:process";
import { asPayment, customerRef, normalizedEmail, sessionIdPattern, stripeCheckoutUrl, stripeKey, validEmail } from "../server/expopay-klarna.js";

const ttl = 1800;
const authUrl = "https://api.davveroo.it/api/auth/login";
const stripeBase = "https://api.stripe.com/v1/checkout/sessions";

function config(env) {
  try {
    const { EXPOPAY_CUSTOMER_ORIGIN: origin, EXPOPAY_CUSTOMER_SESSION_SECRET: secret } = env;
    const url = new URL(origin);
    const local = !env.VERCEL && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.origin !== origin || (!local && url.protocol !== "https:") || !/^[0-9a-f]{64}$/.test(secret || "") ||
        secret === env.EXPOPAY_ADMIN_SESSION_SECRET || secret === env.EXPOPAY_ADMIN_ACCESS_CODE) return;
    const production = env.VERCEL_ENV === "production";
    const live = liveConfig(env);
    return { origin, secret, name: local ? "expopay_customer_local" : "__Host-expopay_customer", local,
      stripe: production ? (live?.key || "") : stripeKey(env), live };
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

export function createCustomerPortal({ env = process.env, request = globalThis.fetch, now = Date.now } = {}) {
  return async (req, res) => {
    res.removeHeader("Access-Control-Allow-Origin");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const cfg = config(env);
    if (!cfg) return json(res, 503, { error: "Accesso cliente non ancora configurato in questa anteprima." });

    const session = getSession(req, cfg, now);
    if (req.method === "GET") return session
      ? json(res, 200, { checkoutEnabled: Boolean(cfg.stripe), ...(cfg.live ? {mode:"live"} : {}) })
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
    if (!body || typeof body !== "object" || Array.isArray(body) || Buffer.byteLength(JSON.stringify(body)) > 4096) return json(res, 400, { error: "Richiesta non valida." });

    try {
      if (body.action === "logout") {
        res.setHeader("Set-Cookie", makeCookie(cfg, "", 0));
        return json(res, 200, { ok: true });
      }
      if (body.action === "login") {
        const email = normalizedEmail(body.email);
        const password = typeof body.password === "string" ? body.password : "";
        if (!validEmail(email) || !password || password.length > 256)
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
            normalizedEmail(data?.user?.email) !== email || !Array.isArray(data?.user?.roles) || !data.user.roles.includes("customer")) {
          return json(res, 403, { error: "Serve un account cliente Davveroo." });
        }
        const value = `${Math.floor(now() / 1000) + ttl}.${customerRef(email)}.${randomBytes(16).toString("hex")}`;
        res.setHeader("Set-Cookie", makeCookie(cfg, `${value}.${sign(cfg, value)}`, ttl));
        return json(res, 200, { ok: true });
      }
      if (!session) return json(res, 401, { error: "Accedi per continuare." });
      if (!cfg.stripe) return json(res, 503, { error: "Checkout ExpoPay non attivo." });
      const headers = { Authorization: `Bearer ${cfg.stripe}` };
      if (body.action === "checkout" || body.action === "status") {
        let ownerAccount;
        if (typeof body.sessionId !== "string" || !(cfg.live ? liveSessionPattern : sessionIdPattern).test(body.sessionId))
          return json(res, 400, { error: "Link di pagamento non valido." });
        if (cfg.live) {
          const owner = await readJson(request, "https://api.stripe.com/v1/account", { headers });
          if (!owner.ok) throw Error();
          ownerAccount = await owner.json();
          if (ownerAccount?.id !== cfg.live.platform) throw Error();
        }
        const upstream = await readJson(request, `${stripeBase}/${body.sessionId}`, { headers });
        const data = await upstream.json();
        if (upstream.status === 404) return json(res, 404, { error: "Pagamento non trovato per questo account." });
        if (!upstream.ok) throw new Error();
        const payment = cfg.live ? livePayment(data) : asPayment(data,cfg.origin);
        if (!payment || data.id !== body.sessionId || data.client_reference_id !== session.sub) {
          return json(res, 404, { error: "Pagamento non trovato per questo account." });
        }
        if (body.action === "status") return json(res, 200, { payment: {
          amountCents: payment.amountCents, description: payment.description, merchant: payment.merchant, status: payment.status,
        } });
        if (body.confirmed !== true) return json(res, 400, { error: "Conferma di voler aprire il checkout Klarna." });
        const url = cfg.live ? liveCheckoutUrl(data.url,data.id) : stripeCheckoutUrl(data.url);
        if (payment.status !== "pending" || !url) return json(res, 409, { error: "Il checkout non è più aperto. Aggiorna lo stato." });
        if (cfg.live) {
          const readableConnect = async (path) => {
            if (path === "account") return ownerAccount;
            const connected = await readJson(request, "https://api.stripe.com/v1/" + path, { headers });
            if ([403, 404].includes(connected.status)) return null;
            if (!connected.ok) throw Error();
            return connected.json();
          };
          if (!await eligibleConnect(readableConnect, cfg.live, data.metadata.partner_id)) {
            return json(res, 409, { error: "Il conto del partner non è abilitato. Non è stato avviato alcun pagamento." });
          }
        }
        return json(res, 200, { url });
      }
      return json(res, 400, { error: "Azione non valida." });
    } catch {
      return json(res, 502, { error: "Il servizio non ha confermato l’operazione. Riprova tra poco." });
    }
  };
}

export default createCustomerPortal();
