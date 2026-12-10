import { createSharedBusiness } from "../server/expopay-shared-business.js";
import { businessConfig, businessCookie, checkAccess, identifyToken, inspectSession, isPartner, makeSession, sessionMatches, ttl } from "../server/expopay-business.js";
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
    if(r.status===404 && path.startsWith("accounts/")) return null;
    if(!r.ok) throw Error("stripe_request_failed");
    return r.json();
  }
  return async (req,res) => {
    res.removeHeader("Access-Control-Allow-Origin");
    res.setHeader("Cache-Control","private, no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("X-Robots-Tag","noindex, nofollow");
    if(env.VERCEL_ENV === "production") return shared(req,res);
    const cfg=businessConfig(env);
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
    const denied=()=>json(res,401,{error:"Email o codice attività non validi, oppure sessione scaduta."});
    try{
      if(body?.action==="login"){
        const email=normalizedEmail(body.email), code=identifyToken(body.token);
        if(!validEmail(email)||!code) return denied();
        const account=await stripe(cfg.key,"accounts/"+code[1]);
        if(!isPartner(account,code[1]) || !checkAccess(cfg,account,email,code[2])) return denied();
        res.setHeader("Set-Cookie",businessCookie(cfg,makeSession(cfg,account,now),ttl));
        return json(res,200,{ok:true});
      }
      const session=inspectSession(cfg,req.headers.cookie,now);
      if(!session) return denied();
      const account=await stripe(cfg.key,"accounts/"+session.id);
      if(!sessionMatches(cfg,account,session)) return denied();
      const name=String(account.metadata.expopay_partner_name || account.business_profile?.name || "Attività ExpoPay");
      if(req.method==="GET") return json(res,200,{name,checkoutReady:ready(account),paymentsEnabled:cfg.payments});
      if(body.action==="onboard"){
        const r=await stripe(cfg.key,"account_links",form({account:session.id,type:"account_onboarding",
          refresh_url:cfg.origin+"/business?stripe=refresh",return_url:cfg.origin+"/business?stripe=return"}));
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
