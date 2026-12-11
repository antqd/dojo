import { connectStatus, independentPayment, independentPaymentInput, makeLiveCheckout } from "../server/expopay-klarna-live.js";
import { paymentLink } from "../server/expopay-payment-link.js";
import { createSharedBusiness } from "../server/expopay-shared-business.js";
import { businessConfig, businessCookie, checkAccess, checkBusinessPassword, identifyToken, inspectSession, isPartner, makeSession, passwordAccountId, sessionMatches, ttl, validBusinessPassword } from "../server/expopay-business.js";
import { asPayment, feeCents, makeKlarnaSession, normalizedEmail, validEmail } from "../server/expopay-klarna.js";

const json = (res, status, value) => {
  res.statusCode = status;
  res.setHeader("Content-Type","application/json; charset=utf-8");
  res.end(JSON.stringify(value));
};
const ready = a => a.charges_enabled === true && a.capabilities?.transfers === "active";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const form = body => ({ method:"POST", headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams(body) });
function linkedUrl(value) {
  try {
    const u = new URL(value);
    return u.origin === "https://connect.stripe.com" && !u.username && !u.password && u.pathname.startsWith("/setup/") ? u.href : null;
  } catch { return null; }
}

export function createBusinessPortal({env=process.env, request=globalThis.fetch, now=Date.now}={}) {
  const shared = createSharedBusiness({env,request,now});
  async function stripe(key,path,options={}) {
    const r=await request("https://api.stripe.com/v1/"+path,{...options,redirect:"error",signal:AbortSignal.timeout(6000),
      headers:{Authorization:"Bearer "+key,...options.headers}});
    if([403,404].includes(r.status) && path.startsWith("accounts/")) return null;
    if(!r.ok) throw Error("stripe_request_failed");
    return r.json();
  }
  return async (req,res) => {
    res.removeHeader("Access-Control-Allow-Origin");
    res.setHeader("Cache-Control","private, no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("X-Robots-Tag","noindex, nofollow");
    const cfg=businessConfig(env);
    if(env.VERCEL_ENV === "production" && !env.EXPOPAY_INDEPENDENT_SESSION_SECRET) return shared(req,res);
    if(!cfg) return json(res,503,{error:"Area attività non ancora attiva."});
    if(!["GET","POST"].includes(req.method)){res.setHeader("Allow","GET, POST");return json(res,405,{error:"Metodo non consentito."});}
    let body;
    if(req.method==="POST"){
      if(req.headers.origin!==cfg.origin || !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"]??"")) return json(res,403,{error:"Richiesta non consentita."});
      if(Number(req.headers["content-length"]||0)>4096) return json(res,413,{error:"Richiesta troppo grande."});
      try {body=typeof req.body==="string"?JSON.parse(req.body):req.body;
        if(!body || typeof body!=="object" || Array.isArray(body) || Buffer.byteLength(JSON.stringify(body))>4096) throw Error();
      } catch {return json(res,400,{error:"Richiesta non valida."});}
      if(body.action==="logout"){res.setHeader("Set-Cookie",businessCookie(cfg,"",0));return json(res,200,{ok:true});}
    }
    const denied=()=>json(res,401,{error:"Credenziali attività non valide o sessione scaduta."});
    try{
      const stripeAccount = (path, options) => stripe(cfg.key, path, options);
      const confirmedPlatform = async () => !cfg.live || (await stripeAccount("account")).id === cfg.platform;
      if(body?.action==="login"){
        const email = normalizedEmail(body.email);
        const passwordLogin = body.accessLink !== undefined;
        const code = passwordLogin ? null : identifyToken(body.token);
        const accountId = passwordLogin ? passwordAccountId(cfg, body.accessLink) : code?.[1];
        if (!validEmail(email) || !accountId || (passwordLogin && !validBusinessPassword(body.password))) return denied();
        if (!await confirmedPlatform()) return json(res, 503, {error:"Stripe non ha confermato la piattaforma ExpoPay."});
        const account = await stripeAccount("accounts/" + accountId);
        if (!isPartner(account, accountId, cfg)) return denied();
        const accepted = passwordLogin
          ? await checkBusinessPassword(cfg, account, email, body.password)
          : checkAccess(cfg, account, email, code[2]);
        if (!accepted) return denied();
        res.setHeader("Set-Cookie",businessCookie(cfg,makeSession(cfg,account,now),ttl));
        return json(res,200,{ok:true});
      }
      const session=inspectSession(cfg,req.headers.cookie,now);
      if(!session) return denied();
      const account=await stripe(cfg.key,"accounts/"+session.id);
      if(!sessionMatches(cfg,account,session)) return denied();
      const name=String(account.metadata.expopay_partner_name || account.business_profile?.name || "Attività ExpoPay");
      if (cfg.live) {
        const status = await connectStatus(path => path === "accounts/" + session.id ? account : stripeAccount(path), cfg, session.id);
        const checkoutReady = status === "ready";
        if (req.method === "GET") return json(res, 200, {name, mode:"independent", checkoutReady, paymentsEnabled:cfg.payments,
          canOnboard:status === "stripe_incomplete", reason:status});
        if (body.action === "onboard" && status !== "stripe_incomplete") {
          return json(res, 422, {error:"Onboarding Stripe non disponibile per questo conto."});
        }
        if (body.action !== "onboard") {
          if (!cfg.payments) return json(res, 503, {error:"Gli incassi Klarna non sono attivi."});
          if (!checkoutReady) return json(res, 422, {error:"Stripe non ha confermato un conto Connect abilitato per questa attività."});
          const withLink = order => ({...order, link:paymentLink(cfg, order.id)});
          if (body.action === "list") {
            const recent = await stripeAccount("checkout/sessions?limit=100");
            if (!Array.isArray(recent.data)) throw Error();
            return json(res, 200, {payments:recent.data.map(item => independentPayment(item, session.id)).filter(Boolean).map(withLink), partial:recent.has_more === true});
          }
          if (body.action !== "create-payment") return json(res, 400, {error:"Azione non valida."});
          const payment = independentPaymentInput(body);
          if (!payment) return json(res, 400, {error:"Controlla importo, descrizione del prodotto e conferma."});
          const order = await makeLiveCheckout(stripeAccount, cfg, {accountId:session.id, name, payment});
          return order ? json(res, 201, {payment:withLink(order)})
            : json(res, 422, {error:"Stripe non ha confermato il conto Connect dell’attività."});
        }
      }
      if(req.method==="GET") return json(res,200,{name,checkoutReady:ready(account),paymentsEnabled:cfg.payments});
      if(body.action==="onboard"){
        const r = await stripeAccount("account_links", form({account:session.id, type:"account_onboarding",
          refresh_url:cfg.origin+"/business?stripe=refresh", return_url:cfg.origin+"/business?stripe=return"}));
        const url=linkedUrl(r?.url);
        return url?json(res,200,{url}):json(res,502,{error:"Link Stripe non disponibile."});
      }
      if(!cfg.payments) return json(res,503,{error:"Area clienti non configurata su questo dominio."});
      if(body.action==="list"){
        const r=await stripe(cfg.key,"checkout/sessions?limit=100");
        if(!Array.isArray(r?.data)) throw Error();
        const payments=r.data.filter(x=>x?.metadata?.partner_id===session.id).map(x=>asPayment(x,cfg.origin)).filter(Boolean);
        return json(res,200,{payments,partial:r.has_more===true});
      }
      if(body.action==="create-payment"){
        if(!ready(account)) return json(res,422,{error:"Completa l’attivazione Stripe prima di creare pagamenti."});
        const amount=body.amountCents, email=normalizedEmail(body.email), description=typeof body.description==="string"?body.description.trim():"";
        if(!Number.isSafeInteger(amount)||amount<100||amount>450000||feeCents(amount)>=amount||!validEmail(email)||
           description.length<2||description.length>120||!uuid.test(body.idempotency||"")||body.confirmed!==true){
          return json(res,400,{error:"Verifica importo, descrizione, email cliente e conferma."});
        }
        // The connected-account ID is taken only from the verified session.
        const payment=await makeKlarnaSession(stripe,{key:cfg.key,origin:cfg.origin,business:session.id,amount,description,email,idempotency:session.id+"-"+body.idempotency});
        return payment?json(res,201,{payment}):json(res,422,{error:"Profilo Stripe non pronto."});
      }
      return json(res,400,{error:"Azione non valida."});
    }catch{return json(res,502,{error:"Stripe non ha confermato l’operazione. Aggiorna lo stato prima di riprovare."});}
  };
}
export default createBusinessPortal();
