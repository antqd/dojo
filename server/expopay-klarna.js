import { createHash } from "node:crypto";

export const sessionIdPattern = /^cs_test_[a-zA-Z0-9]{10,150}$/;
export const source = "expopay-klarna";
export const accountPattern = /^acct_[a-zA-Z0-9]{3,100}$/;
export const stripeKey = (env) => /^(sk|rk)_test_[a-zA-Z0-9]+$/.test(env.EXPOPAY_STRIPE_SECRET_KEY || "")
  ? env.EXPOPAY_STRIPE_SECRET_KEY : "";
export const normalizedEmail = (email) => typeof email === "string" ? email.trim().toLowerCase() : "";
export const validEmail = (email) => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
export const customerRef = (email) => createHash("sha256").update("expopay-klarna:" + email).digest("base64url");
export const feeCents = (amount) => Math.round(amount * 0.0599) + 40;

export function stripeCheckoutUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://checkout.stripe.com" && url.pathname.startsWith("/c/pay/cs_test_") ? url.href : null;
  } catch { return null; }
}

export function asPayment(session, origin) {
  if (session?.livemode !== false || session?.metadata?.source !== source ||
      !sessionIdPattern.test(session.id) || session.currency !== "eur" ||
      !Number.isSafeInteger(session.amount_total) || session.amount_total < 100) return null;
  return {
    id: session.id,
    amountCents: session.amount_total,
    description: session.metadata.description || "Pagamento ExpoPay",
    merchant: session.metadata.merchant || "",
    status: session.payment_status === "paid" ? "paid"
      : session.status === "expired" ? "expired" : session.status === "open" ? "pending" : "processing",
    link: `${origin}/clienti?pagamento=${encodeURIComponent(session.id)}`,
    ...(Number.isSafeInteger(session.created) ? { created: session.created } : {}),
  };
}

export async function makeKlarnaSession(stripeFetch, { key, origin, business, description, amount, email, idempotency }) {
  const account = await stripeFetch(key, `accounts/${business}`);
  if (account?.id !== business || account?.deleted ||
      account?.metadata?.expopay_source !== "expopay-dojo" ||
      account?.charges_enabled !== true || account?.capabilities?.transfers !== "active") {
    return null;
  }
  const merchant = String(account.metadata.expopay_partner_name || account.business_profile?.name || "Partner ExpoPay").slice(0,120);
  const fields = new URLSearchParams({
    mode: "payment",
    locale: "it",
    billing_address_collection: "required",
    "payment_method_types[0]": "klarna",
    "line_items[0][price_data][currency]": "eur",
    "line_items[0][price_data][product_data][name]": description,
    "line_items[0][price_data][unit_amount]": String(amount),
    "line_items[0][quantity]": "1",
    client_reference_id: customerRef(email),
    "metadata[source]": source,
    "metadata[description]": description,
    "metadata[merchant]": merchant,
    "metadata[partner_id]": business,
    "payment_intent_data[application_fee_amount]": String(feeCents(amount)),
    "payment_intent_data[transfer_data][destination]": business,
    "payment_intent_data[metadata][kind]": "business_payment",
    "payment_intent_data[metadata][paymentMethod]": "klarna",
    "payment_intent_data[metadata][source]": source,
    success_url: `${origin}/clienti?esito=ritorno&pagamento={CHECKOUT_SESSION_ID}`,
    // Return to the app without claiming failure or changing Stripe state.
    cancel_url: `${origin}/clienti?esito=annullato`,
  });
  const result = await stripeFetch(key, "checkout/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `expopay-klarna-${idempotency}` },
    body: fields,
  });
  const order = asPayment(result, origin);
  if (!order || order.amountCents !== amount || !stripeCheckoutUrl(result.url)) throw new Error("Unconfirmed Stripe test session");
  return order;
}
