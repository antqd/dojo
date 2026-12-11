import { accountPattern, customerRef, feeCents, normalizedEmail, validEmail } from "./expopay-klarna.js";

export const liveOrigin = "https://www.expopay.it";
export const liveSource = "expopay-klarna-live";
export const liveSessionPattern = /^cs_live_[a-zA-Z0-9]{10,150}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function stripePlatformConfig(env) {
  if (env.VERCEL_ENV !== "production" ||
      !/^(?:rk|sk)_live_[A-Za-z0-9]+$/.test(env.EXPOPAY_STRIPE_SECRET_KEY || "") ||
      !accountPattern.test(env.EXPOPAY_LIVE_STRIPE_PLATFORM_ID || "")) return null;
  return { key: env.EXPOPAY_STRIPE_SECRET_KEY, platform: env.EXPOPAY_LIVE_STRIPE_PLATFORM_ID };
}

export function liveReadinessConfig(env) {
  return env.EXPOPAY_LIVE_READINESS === "1" ? stripePlatformConfig(env) : null;
}

export function liveConfig(env) {
  if (env.EXPOPAY_LIVE_ENABLED !== "1" || env.EXPOPAY_LIVE_SCOPE !== "eligible" ||
      env.EXPOPAY_CUSTOMER_ORIGIN !== liveOrigin ||
      !/^[0-9a-f]{64}$/.test(env.EXPOPAY_CUSTOMER_SESSION_SECRET || "") ||
      [env.EXPOPAY_SHARED_BUSINESS_SECRET,env.EXPOPAY_ADMIN_ACCESS_CODE,env.EXPOPAY_ADMIN_SESSION_SECRET,env.EXPOPAY_BUSINESS_SESSION_SECRET].includes(env.EXPOPAY_CUSTOMER_SESSION_SECRET)) return null;
  return stripePlatformConfig(env);
}
export function liveCheckoutUrl(input, id) {
  try {
    const url = new URL(input);
    return liveSessionPattern.test(id || "") && url.origin === "https://checkout.stripe.com" &&
      !url.username && !url.password && ["/c/pay/"+id,"/pay/"+id].includes(url.pathname) ? url.href : null;
  } catch { return null; }
}
function parseLivePayment(session) {
  if (session?.livemode !== true ||
      !liveSessionPattern.test(session.id) || session.currency !== "eur" ||
      !Array.isArray(session.payment_method_types) || session.payment_method_types.length !== 1 || session.payment_method_types[0] !== "klarna" ||
      !accountPattern.test(session.metadata?.partner_id || "") ||
      !Number.isSafeInteger(session.amount_total) || session.amount_total < 100 || session.amount_total > 450000) return null;
  return { id:session.id, amountCents:session.amount_total, description:String(session.metadata.description || "Pagamento ExpoPay").slice(0,120),
    merchant:String(session.metadata.merchant || "").slice(0,160),
    status:session.payment_status==="paid" ? "paid" : session.status==="expired" ? "expired" : session.status==="open" ? "pending" : "processing" };
}
export function livePayment(session, bizId) {
  if (session?.metadata?.source !== liveSource || !/^[1-9][0-9]{0,9}$/.test(session.metadata.business_id || "") ||
      (bizId !== undefined && session.metadata.business_id !== String(bizId))) return null;
  const payment = parseLivePayment(session);
  return payment && {...payment, link:liveOrigin+"/clienti?pagamento="+encodeURIComponent(payment.id)};
}
export function paymentInput(body) {
  if (!body || body.confirmed !== true || !uuid.test(body.idempotency || "")) return null;
  const amount=body.amountCents, email=normalizedEmail(body.email);
  const description=typeof body.description==="string"?body.description.trim():"";
  if(!Number.isSafeInteger(amount)||amount<100||amount>450000||feeCents(amount)>=amount||
      !validEmail(email)||description.length<2||description.length>120||/[\u0000-\u001f\u007f]/.test(description))return null;
  return { amount,email,description,idempotency:body.idempotency };
}
export function connectFromDavveroo(summary,bizId) {
  if (summary?.ok !== true || summary.businessId !== bizId || !Array.isArray(summary.activities)) return null;
  const own=summary.activities.filter(x=>x?.id===bizId);
  return own.length===1 && accountPattern.test(own[0].stripeAccountId||"") ? own[0].stripeAccountId : null;
}
export async function connectStatus(stripe,cfg,accountId) {
  if(!accountPattern.test(accountId||"")||accountId===cfg.platform)return "mapping";
  const platform=await stripe("account");
  if(platform?.id!==cfg.platform||platform?.charges_enabled!==true)return "unavailable";
  const account=await stripe("accounts/"+accountId);
  if(!account || account.deleted || account.id!==accountId)return "not_visible";
  if(account.country!=="IT")return "country";
  if(account.charges_enabled!==true || account.payouts_enabled!==true ||
     account.capabilities?.transfers!=="active")return "stripe_incomplete";
  return "ready";
}
export async function eligibleConnect(stripe,cfg,accountId) {
  return await connectStatus(stripe,cfg,accountId)==="ready";
}
export async function makeLiveCheckout(stripe,cfg,{bizId,accountId,name,payment}) {
  const independent = cfg.live === true;
  if ((!independent && !/^[1-9][0-9]{0,9}$/.test(String(bizId))) || !await eligibleConnect(stripe,cfg,accountId)) return null;
  const source = independent ? "expopay-independent-klarna" : liveSource;
  const values=new URLSearchParams({
    mode:"payment",locale:"it",billing_address_collection:"required",
    "payment_method_types[0]":"klarna",
    "line_items[0][price_data][currency]":"eur",
    "line_items[0][price_data][product_data][name]":payment.description,
    "line_items[0][price_data][unit_amount]":String(payment.amount),"line_items[0][quantity]":"1",
    "metadata[source]":source,"metadata[partner_id]":accountId,
    "metadata[merchant]":name,"metadata[description]":payment.description,
    "payment_intent_data[metadata][source]":source,
    "payment_intent_data[metadata][partner_id]":accountId,
    "payment_intent_data[application_fee_amount]":String(feeCents(payment.amount)),
    "payment_intent_data[transfer_data][destination]":accountId,
    success_url:liveOrigin+(independent ? "/api/expopay-pay?esito=ritorno" : "/clienti?esito=ritorno&pagamento={CHECKOUT_SESSION_ID}"),
    cancel_url:liveOrigin+(independent ? "/api/expopay-pay?esito=annullato" : "/clienti?esito=annullato"),
  });
  if (!independent) {
    values.set("client_reference_id", customerRef(payment.email));
    values.set("metadata[business_id]", String(bizId));
    values.set("payment_intent_data[metadata][business_id]", String(bizId));
  }
  const result=await stripe("checkout/sessions",{
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded","Idempotency-Key":(independent ? source+"-"+accountId : "expopay-live-"+bizId)+"-"+payment.idempotency},body:values
  });
  if (independent) {
    const order = independentPayment(result, accountId);
    if (!order || order.amountCents !== payment.amount || !liveCheckoutUrl(result.url, result.id)) throw Error("unconfirmed_stripe_checkout");
    return order;
  }
  const order=livePayment(result,bizId);
  if(!order||order.amountCents!==payment.amount||result.client_reference_id!==customerRef(payment.email)||
     result.metadata.partner_id!==accountId||!liveCheckoutUrl(result.url,result.id))throw Error("unconfirmed_stripe_checkout");
  return order;
}

export function independentPayment(session, accountId) {
  if (session?.metadata?.source !== "expopay-independent-klarna" || session.metadata.partner_id !== accountId) return null;
  return parseLivePayment(session);
}

export function independentPaymentInput(body) {
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const amount = body.amountCents;
  if (body.confirmed !== true || !uuid.test(body.idempotency || "") ||
      !Number.isSafeInteger(amount) || amount < 100 || amount > 450000 || feeCents(amount) >= amount ||
      description.length < 2 || description.length > 120 || /[\u0000-\u001f\u007f]/.test(description)) return null;
  return {amount, description, idempotency: body.idempotency};
}
