import { createHmac, timingSafeEqual } from "node:crypto";
import { businessConfig, isPartner } from "./expopay-business.js";
import { eligibleConnect, independentPayment, liveCheckoutUrl, liveSessionPattern } from "./expopay-klarna-live.js";

const sign = (cfg, id) => createHmac("sha256", Buffer.from(cfg.secret, "hex"))
  .update("expopay-payment-link:" + id).digest("base64url");

export const paymentLink = (cfg, id) => cfg.origin + "/api/expopay-pay?session=" + id + "&proof=" + sign(cfg, id);

export function createPaymentRedirect({env = process.env, request = globalThis.fetch} = {}) {
  const cfg = businessConfig(env);
  return async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    const reply = (status, message) => { res.statusCode = status; res.end(message); };
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return reply(405, "Metodo non consentito.");
    }
    const query = new URL(req.url, "https://www.expopay.it").searchParams;
    if (query.get("esito") === "ritorno") return reply(200, "Se hai completato il pagamento, consulta la conferma di Stripe.");
    if (query.get("esito") === "annullato") return reply(200, "Checkout chiuso. Puoi riaprire il link ricevuto dall’attività.");
    if (!cfg?.live || !cfg.payments) return reply(503, "Pagamenti ExpoPay non disponibili.");
    const id = query.get("session"), proof = query.get("proof");
    if (!liveSessionPattern.test(id || "") || !/^[A-Za-z0-9_-]{43}$/.test(proof || "") ||
        !timingSafeEqual(Buffer.from(proof), Buffer.from(sign(cfg, id)))) {
      return reply(404, "Link di pagamento non valido.");
    }
    try {
      const stripe = async (path) => {
        const response = await request("https://api.stripe.com/v1/" + path, {
          headers: {Authorization: "Bearer " + cfg.key}, redirect: "error", signal: AbortSignal.timeout(6000),
        });
        if ([403, 404].includes(response.status)) return null;
        if (!response.ok) throw Error();
        return response.json();
      };
      const session = await stripe("checkout/sessions/" + id);
      const accountId = session?.metadata?.partner_id;
      const payment = independentPayment(session, accountId);
      const url = payment?.id === id && liveCheckoutUrl(session.url, id);
      if (payment?.status !== "pending" || !url) return reply(410, "Questo checkout non è più disponibile.");
      const ready = await eligibleConnect(async (path) => {
        const account = await stripe(path);
        return path === "account" || isPartner(account, accountId, cfg) ? account : null;
      }, cfg, accountId);
      if (!ready) return reply(409, "Stripe non ha confermato il conto Connect dell’attività. Il pagamento è bloccato.");
      res.setHeader("Location", url);
      return reply(303, "Apertura di Stripe Checkout.");
    } catch {
      return reply(502, "Stripe non ha confermato il pagamento. Riprova tra poco.");
    }
  };
}
