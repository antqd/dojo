import { businessConfig, createAccess, createPasswordDigest, credentialMode, digestField, isPartner, passwordLoginLink, validBusinessPassword } from "../server/expopay-business.js";
import { Buffer } from "node:buffer";
import process from "node:process";
import { accountPattern, asPayment, feeCents, makeKlarnaSession, normalizedEmail, stripeKey, validEmail } from "../server/expopay-klarna.js";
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
    const email = normalizedEmail(env.EXPOPAY_ADMIN_EMAIL);
    if (!validEmail(email)) return;
    if (!/^[0-9a-f]{64}$/.test(code ?? "") || !/^[0-9a-f]{64}$/.test(secret ?? "") || code === secret) return;
    const access = businessConfig(env);
    const production = env.VERCEL_ENV === "production";
    const live = production && access?.origin === url.origin ? access : null;
    return { origin: url.origin, local, email, code, secret, live, production,
      stripeKey: production ? live?.key : stripeKey(env),
      checkoutEnabled: !production && env.EXPOPAY_CUSTOMER_ORIGIN === url.origin };
  } catch {
    return undefined;
  }
}

function signed(data, cfg) {
  return createHmac("sha256", Buffer.from(cfg.secret, "hex"))
    .update(cfg.origin + ":" + cfg.email + ":" + cfg.code + ":" + data).digest("base64url");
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
function partnerSummary(account, access) {
  const accessMode = credentialMode(account);
  const checkoutReady = account.charges_enabled === true && account.capabilities?.transfers === "active";
  return {
    id: account.id,
    name: account.metadata?.expopay_partner_name || account.business_profile?.name || "",
    email: account.email || "",
    country: account.country || "",
    city: account.metadata?.expopay_partner_city || "",
    phone: account.metadata?.expopay_partner_phone || "",
    accessEnabled: accessMode !== null,
    ...(accessMode === "password" && access && isPartner(account, account.id, access) && {
      passwordUrl: passwordLoginLink(access, account.id),
    }),
    checkoutReady,
    status: checkoutReady && account.payouts_enabled === true ? "active" : account.details_submitted ? "verification" : "pending",
  };
}

async function stripeFetch(request, key, path, options = {}) {
  const result = await request(`https://api.stripe.com/v1/${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${key}`, ...(options.headers || {}) },
    redirect: "error",
    signal: AbortSignal.timeout(6000),
  });
  if (!result.ok) throw Object.assign(new Error("Stripe request did not succeed"), {status:result.status});
  const data = await result.json();
  if (!data || typeof data !== "object") throw new Error("Invalid Stripe response");
  return data;
}

async function listPartners(request, key, marker = source) {
  const partners = [];
  let cursor;
  for (let page = 0; page < 10; page++) {
    const query = new URLSearchParams({ limit: "100" });
    if (cursor) query.set("starting_after", cursor);
    const results = await stripeFetch(request, key, `accounts?${query}`);
    if (!Array.isArray(results.data)) throw new Error("Invalid Stripe list");
    for (const account of results.data) {
      if (account.metadata?.expopay_source === marker) partners.push(account);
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
        if (typeof body.email !== "string" || body.email.length > 254 || !equals(normalizedEmail(body.email), cfg.email) ||
            typeof body.code !== "string" || !/^[0-9a-f]{64}$/.test(body.code) || !equals(body.code, cfg.code)) {
          return response(res, 401, { error: "Email o password non valide." });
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
        ? response(res, 200, { configured: false, partners: [], ...(cfg.production && {mode:"live"}) })
        : response(res, 503, { error: "Configurazione Stripe ExpoPay incompleta." });
    }

    try {
      const marker = cfg.live?.source ?? source;
      if (cfg.live && (await stripeFetch(request, cfg.stripeKey, "account")).id !== cfg.live.platform) {
        return response(res, 503, { error: "Stripe non ha confermato la piattaforma ExpoPay." });
      }
      if (req.method === "GET") {
        const partners = await listPartners(request, cfg.stripeKey, marker);
        return response(res, 200, { configured: true, mode: cfg.live ? "live" : "test", checkoutEnabled: cfg.checkoutEnabled, businessEnabled: !!businessConfig(env), partners: partners.map(account => partnerSummary(account, businessConfig(env))) });
      }
      if (["create-payment", "list-payments"].includes(body.action)) {
        if (!cfg.checkoutEnabled) return response(res, 503, { error: "Configura l’area clienti sullo stesso dominio dell’admin." });
        const stripe = stripeFetch.bind(null, request);
        if (body.action === "list-payments") {
          const recent = await stripe(cfg.stripeKey, "checkout/sessions?limit=100");
          if (!Array.isArray(recent.data)) throw new Error("Invalid Stripe list");
          return response(res, 200, { payments: recent.data.map((item) => asPayment(item, cfg.origin)).filter(Boolean), partial: recent.has_more === true });
        }
        const { amountCents, partnerId, idempotency } = body;
        const description = typeof body.description === "string" ? body.description.trim() : "";
        const email = normalizedEmail(body.email);
        if (!Number.isSafeInteger(amountCents) || amountCents < 100 || amountCents > 450000 || feeCents(amountCents) >= amountCents ||
            !validEmail(email) || description.length < 2 || description.length > 120 || !accountPattern.test(partnerId || "") ||
            !/^[a-f0-9-]{36}$/.test(idempotency || "") || body.confirmed !== true) {
          return response(res, 400, { error: "Controlla importo, descrizione, partner, email e conferma della modalità test." });
        }
        const payment = await makeKlarnaSession(stripe, {key:cfg.stripeKey, origin:cfg.origin, business:partnerId, amount:amountCents, description, email, idempotency});
        return payment
          ? response(res, 201, { payment })
          : response(res, 422, { error: "Il conto Connect del partner non è abilitato a ricevere questo pagamento." });
      }
      if (["issue-business-access", "set-business-password", "revoke-business-access"].includes(body.action)) {
        const access = businessConfig(env);
        if (!access) return response(res, 503, { error: "Area attività non configurata in questa anteprima." });
        if (!accountPattern.test(body.partnerId || "") || body.confirmed !== true) return response(res, 400, { error: "Seleziona il partner e conferma." });
        const setPassword = body.action === "set-business-password";
        if (setPassword && !validBusinessPassword(body.password)) {
          return response(res, 400, { error: "Usa una password da 16 a 128 caratteri." });
        }
        const path = "accounts/" + body.partnerId;
        const account = await stripeFetch(request, access.key, path);
        if (!isPartner(account, body.partnerId, access)) return response(res, 404, { error: "Partner ExpoPay non trovato." });
        const revoke = body.action === "revoke-business-access";
        const issued = revoke || setPassword ? null : createAccess(access, account);
        const digest = setPassword ? await createPasswordDigest(access, account, body.password) : issued?.digest;
        if (!revoke && !digest) return response(res, 422, { error: "Verifica l’email del partner su Stripe." });
        const updated = await stripeFetch(request, access.key, path, {
          method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ ["metadata[" + digestField + "]"]: digest || "" }),
        });
        if (!isPartner(updated, body.partnerId, access) || String(updated.metadata[digestField] ?? "") !== (digest || "")) {
          throw Error("unconfirmed_metadata_update");
        }
        if (revoke) return response(res, 200, { ok:true });
        if (setPassword) return response(res, 200, { url:passwordLoginLink(access, account.id) });
        return response(res, 200, { email:issued.email, token:issued.token, url:cfg.origin + "/business" });
      }
      const linking = body.action === "link-account";
      if (body.action !== "create" && !linking) return response(res, 400, { error: "Azione non valida." });
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const email = normalizedEmail(body.email);
      const city = typeof body.city === "string" ? body.city.trim() : "";
      const phone = typeof body.phone === "string" ? body.phone.trim() : "";
      if (name.length < 2 || name.length > 120 || [...name].some((char) => char.charCodeAt(0) < 32) ||
          email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return response(res, 400, { error: "Inserisci ragione sociale ed email valide." });
      }
      if (city.length > 100 || /[\u0000-\u001f\u007f]/.test(city) ||
          (phone && (!/^[+\d(). /-]{4,32}$/.test(phone) || phone.replace(/\D/g, "").length < 4))) {
        return response(res, 400, { error: "Controlla il comune e il numero di telefono." });
      }
      const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
      if (linking && !accountPattern.test(accountId)) {
        return response(res, 400, { error: "Inserisci un ID Stripe Connect valido, nel formato acct_…." });
      }
      if (body.confirmed !== true) return response(res, 400, {
        error: linking ? "Conferma il collegamento del conto Stripe." : "Conferma la creazione del conto Stripe.",
      });

      const key = partnerKey(email);
      const current = await listPartners(request, cfg.stripeKey, marker);
      const existing = current.find(account => account.metadata?.expopay_partner_key === key ||
        (linking && normalizedEmail(account.email) === email));
      if (existing) {
        if (linking && existing.id !== accountId) {
          return response(res, 409, { error: "Questa email è già associata a un altro conto ExpoPay." });
        }
        if (!linking) return response(res, 200, { partner: partnerSummary(existing, businessConfig(env)), existing:true });
      }

      const metadata = new URLSearchParams({
        "metadata[expopay_source]": marker,
        "metadata[expopay_partner_key]": key,
        "metadata[expopay_partner_name]": name,
      });
      if (city) metadata.set("metadata[expopay_partner_city]", city);
      if (phone) metadata.set("metadata[expopay_partner_phone]", phone);

      if (linking) {
        const platformId = cfg.live?.platform ?? (await stripeFetch(request, cfg.stripeKey, "account")).id;
        if (!accountPattern.test(platformId || "") || accountId === platformId) {
          return response(res, 422, { error: "Inserisci il conto Connect dell’esercente, non il conto della piattaforma." });
        }
        const path = "accounts/" + accountId;
        let account;
        try {
          account = await stripeFetch(request, cfg.stripeKey, path);
        } catch (error) {
          if ([403, 404].includes(error.status)) {
            return response(res, 422, { error: "Il conto Connect non è accessibile dalla piattaforma ExpoPay." });
          }
          throw error;
        }
        if (account.id !== accountId || account.deleted || account.country !== "IT") {
          return response(res, 422, { error: "Stripe non ha confermato un conto Connect italiano valido." });
        }
        if (normalizedEmail(account.email) !== email) {
          return response(res, 422, { error: "L’email dell’esercente deve coincidere con quella del conto Stripe." });
        }
        if (account.metadata?.expopay_source === marker && account.metadata.expopay_partner_key === key) {
          return response(res, 200, { partner:partnerSummary(account, businessConfig(env)), existing:true });
        }
        if (account.metadata?.expopay_source || account.metadata?.expopay_partner_key || account.metadata?.[digestField]) {
          return response(res, 409, { error: "Questo conto Connect è già associato a un’altra registrazione." });
        }
        const updated = await stripeFetch(request, cfg.stripeKey, path, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: metadata,
        });
        if (updated.id !== accountId || updated.deleted || updated.country !== "IT" || normalizedEmail(updated.email) !== email ||
            updated.metadata?.expopay_source !== marker || updated.metadata?.expopay_partner_key !== key) {
          throw new Error("Stripe did not confirm the linked account");
        }
        return response(res, 201, { partner:partnerSummary(updated), existing:false });
      }

      const form = new URLSearchParams({
        type: "express",
        country: "IT",
        email,
        "business_profile[name]": name,
        "capabilities[card_payments][requested]": "true",
        "capabilities[transfers][requested]": "true",
      });
      for (const [field, value] of metadata) form.set(field, value);
      const account = await stripeFetch(request, cfg.stripeKey, "accounts", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `${marker}-${key}` },
        body: form,
      });
      if (!accountPattern.test(account.id || "") || (cfg.live && !isPartner(account, account.id, cfg.live))) {
        throw new Error("Invalid Stripe account");
      }
      return response(res, 201, { partner: partnerSummary(account), existing: false });
    } catch {
      return response(res, 502, { error: "Stripe non ha confermato l’operazione. Aggiorna l’elenco prima di riprovare." });
    }
  };
}

export default createPartnerAdmin();
