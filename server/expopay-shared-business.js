import { connectFromDavveroo, connectStatus, eligibleConnect, liveConfig, liveReadinessConfig, livePayment, makeLiveCheckout, paymentInput } from "./expopay-klarna-live.js";
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { normalizedEmail, validEmail } from "./expopay-klarna.js";

const origin = "https://www.expopay.it";
const backend = "https://api.davveroo.it";
const ttl = 15 * 60;
const cookieName = "__Host-expopay_davveroo_business";
const sign = (secret, value) => createHmac("sha256", Buffer.from(secret,"hex"))
  .update("expopay-shared-business:v1:" + origin + ":" + value).digest("base64url");
const keyFor = secret => createHmac("sha256", Buffer.from(secret,"hex")).update(origin + ":expopay-merchant-live-encryption:v1").digest();
function seal(secret, token, id){
  const iv=randomBytes(12), cipher=createCipheriv("aes-256-gcm",keyFor(secret),iv);
  cipher.setAAD(Buffer.from(String(id)));
  const enc=Buffer.concat([cipher.update(token,"utf8"),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),enc]).toString("base64url");
}
function unseal(secret, record){
  try{
    const b=Buffer.from(record.proof,"base64url"),d=createDecipheriv("aes-256-gcm",keyFor(secret),b.subarray(0,12));
    d.setAAD(Buffer.from(String(record.id)));d.setAuthTag(b.subarray(12,28));
    return Buffer.concat([d.update(b.subarray(28)),d.final()]).toString("utf8");
  }catch{return null;}
}
const cookie = (value,age) => cookieName+"="+value+"; Path=/; Max-Age="+age+"; Secure; HttpOnly; SameSite=Lax";
const validId = id => Number.isSafeInteger(id) && id > 0;
const safeName = name => typeof name === "string" && name.trim().length && name.length <= 160 &&
  !/[\u0000-\u001f\u007f]/.test(name) && name.trim();
function reply(res,status,data){
  res.statusCode=status;res.setHeader("Content-Type","application/json; charset=utf-8");res.end(JSON.stringify(data));
}
function readSession(value,secret,now){
  const prefix=cookieName+"=";
  const raw=(value||"").split(/;\s*/).find(x=>x.startsWith(prefix))?.slice(prefix.length);
  const match=/^([\w-]{25,3500})\.([\w-]{43})$/.exec(raw??"");
  if(!match || !timingSafeEqual(Buffer.from(match[2]),Buffer.from(sign(secret,match[1]))))return null;
  try{
    const s=JSON.parse(Buffer.from(match[1],"base64url").toString("utf8"));
    const remaining=s.exp-Math.floor(now()/1000);
    return validId(s.id)&&safeName(s.name)&&remaining>0&&remaining<=ttl?s:null;
  }catch{return null;}
}

function readDestinations(raw, platform){
  const byBusiness=new Map(), reserved=new Set();
  if(raw==null||raw==="")return {byBusiness,reserved};
  if(typeof raw!=="string"||raw.length>20000)return null;
  try{
    const rows=JSON.parse(raw);
    if(!Array.isArray(rows)||rows.length>200)return null;
    for(const row of rows){
      if(!Array.isArray(row)||row.length!==2)return null;
      const [id,account]=row;
      if(!validId(id)||typeof account!=="string"||!/^acct_[a-zA-Z0-9]{5,64}$/.test(account)||
         account===platform||byBusiness.has(id)||reserved.has(account))return null;
      byBusiness.set(id,account);
      reserved.add(account);
    }
    return {byBusiness,reserved};
  }catch{return null;}
}

export function createSharedBusiness({env=process.env,request=globalThis.fetch,now=Date.now}={}){
  const upstream=(path,options={})=>request(backend+path,{...options,redirect:"error",signal:AbortSignal.timeout(6000),
    headers:{Accept:"application/json",...options.headers}});
  const stripeFor=live=>async(path,options={})=>{
    const r=await request("https://api.stripe.com/v1/"+path,{...options,redirect:"error",signal:AbortSignal.timeout(6000),
      headers:{Authorization:"Bearer "+live.key,...options.headers}});
    // A connected account not visible to this platform must not unlock checkout.
    if(path.startsWith("accounts/") && !options.method && [403,404].includes(r.status))return null;
    if(!r.ok)throw Error();
    return r.json();
  };
  // Private overrides are only for merchants on a different Stripe platform.
  // Never infer an account from the name, e-mail, browser input or the platform ID.
  const mappings=readDestinations(env.EXPOPAY_CONNECT_DESTINATIONS,env.EXPOPAY_LIVE_STRIPE_PLATFORM_ID);
  async function resolveConnect(s,proof){
    const headers={Authorization:"Bearer "+proof};
    if(!mappings)return {reason:"configuration"};
    const mapped=mappings.byBusiness.get(s.id);
    if(mapped){
      const identity=await upstream("/api/portal/me",{headers});
      if([401,403,404].includes(identity.status))return {expired:true};
      if(!identity.ok)throw Error();
      const p=await identity.json();
      return p?.ok===true && p.business?.id===s.id ? {accountId:mapped} : {expired:true};
    }
    const check=await upstream("/api/portal/stripe/summary?limit=1",{headers});
    if(check.status===401||check.status===403)return {expired:true};
    if(check.status===404)return {reason:"mapping"};
    if(check.status===422){
      let problem;
      try{problem=(await check.json())?.error;}catch{}
      return {reason:problem==="stripe_account_missing"?"missing":
        problem==="stripe_connect_account_invalid"?"davveroo_not_visible":
        problem==="stripe_connect_account_not_ready"?"stripe_incomplete":"mapping"};
    }
    if(!check.ok)throw Error();
    const accountId=connectFromDavveroo(await check.json(),s.id);
    return accountId&&!mappings.reserved.has(accountId)?{accountId}:{reason:"mapping"};
  }
  return async(req,res)=>{
    const secret=env.EXPOPAY_SHARED_BUSINESS_SECRET;
    if(env.VERCEL_ENV!=="production" || !/^[0-9a-f]{64}$/.test(secret??"") ||
      [env.EXPOPAY_ADMIN_ACCESS_CODE,env.EXPOPAY_ADMIN_SESSION_SECRET,env.EXPOPAY_BUSINESS_SESSION_SECRET,env.EXPOPAY_CUSTOMER_SESSION_SECRET].includes(secret)){
      return reply(res,503,{error:"Accesso attività non configurato."});
    }
    const live=liveConfig(env), readiness=live || liveReadinessConfig(env);
    const denied=()=>reply(res,401,{error:"Email o codice attività DavverooPay non validi."});
    if(req.method==="GET"){
      const s=readSession(req.headers.cookie,secret,now);
      if(!s)return denied();
      const state=(available,reason)=>reply(res,200,{name:s.name,mode:available?"live":"shared",
        paymentsEnabled:available,checkoutReady:available,...(reason?{reason}:{}),
        ...(["missing","mapping","davveroo_not_visible","not_visible","stripe_incomplete","country"].includes(reason)?{businessId:s.id}:{})});
      if(!readiness)return state(false);
      const proof=unseal(secret,s);
      if(!proof)return denied();
      try{
        const {expired,accountId,reason}=await resolveConnect(s,proof);
        if(expired)return denied();
        const status=accountId?await connectStatus(stripeFor(readiness),readiness,accountId):reason;
        return status==="ready"?state(!!live,live?null:"verified_closed"):state(false,status);
      }catch{return state(false,"unavailable");}
    }
    if(req.method!=="POST"){res.setHeader("Allow","GET, POST");return reply(res,405,{error:"Metodo non consentito."});}
    if(req.headers.origin!==origin||!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"]??"")){
      return reply(res,403,{error:"Richiesta non consentita."});
    }
    if(Number(req.headers["content-length"]||0)>2048)return reply(res,413,{error:"Richiesta troppo grande."});
    let body;
    try{body=typeof req.body==="string"?JSON.parse(req.body):req.body;
      if(!body||typeof body!=="object"||Array.isArray(body)||Buffer.byteLength(JSON.stringify(body))>2048)throw Error();
    }catch{return reply(res,400,{error:"Richiesta non valida."});}
    if(body.action==="logout"){res.setHeader("Set-Cookie",cookie("",0));return reply(res,200,{ok:true});}
    if(body.action!=="login"){
      if(!live)return reply(res,503,{error:"Gli incassi ExpoPay non sono ancora attivi."});
      const s=readSession(req.headers.cookie,secret,now);
      if(!s)return denied();
      const proof=unseal(secret,s);
      if(!proof)return denied();
      if(!["create-payment","list"].includes(body.action))return reply(res,400,{error:"Azione non disponibile."});
      const payment=body.action==="create-payment"?paymentInput(body):null;
      if(body.action==="create-payment"&&!payment)return reply(res,400,{error:"Controlla importo, descrizione, email e conferma."});
      try{
        const {expired,accountId}=await resolveConnect(s,proof);
        if(expired)return denied();
        if(!accountId||accountId===live.platform)return reply(res,422,{error:"Conto Stripe Connect non verificato."});
        const stripe=stripeFor(live);
        if(body.action==="list"){
          if(!await eligibleConnect(stripe,live,accountId))return reply(res,422,{error:"Conto Connect non abilitato sulla piattaforma ExpoPay."});
          const recent=await stripe("checkout/sessions?limit=100");
          if(!Array.isArray(recent.data))throw Error();
          return reply(res,200,{payments:recent.data.filter(p=>p?.metadata?.partner_id===accountId).map(p=>livePayment(p,s.id)).filter(Boolean),partial:recent.has_more===true});
        }
        const order=await makeLiveCheckout(stripe,live,{bizId:s.id,accountId,name:s.name,payment});
        return order?reply(res,201,{payment:order}):reply(res,422,{error:"Conto Connect non abilitato sulla piattaforma ExpoPay."});
      }catch{return reply(res,502,{error:"Pagamento non confermato. Aggiorna lo storico prima di riprovare."});}
    }
    const email=normalizedEmail(body.email), token=typeof body.token==="string"?body.token.trim():"";
    if(!validEmail(email)||!token||token.length>180||/[\u0000-\u001f\u007f]/.test(token))return denied();
    try{
      const auth=await upstream("/api/business/token/login",{method:"POST",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({email,token})});
      if(auth.status===429)return reply(res,429,{error:"Troppi tentativi. Riprova più tardi."});
      if([400,401,403,422].includes(auth.status))return denied();
      if(!auth.ok)throw Error();
      const session=await auth.json();
      // The upstream email field echoes the submitted address. Only trust persisted contact/owner addresses.
      const addresses=[session?.business_email,session?.owner_email].map(normalizedEmail).filter(validEmail);
      if(session?.ok!==true||!validId(session.business_id)||!addresses.includes(email)||
        typeof session.token!=="string"||session.token.length>(readiness?1400:2500)||
        !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(session.token))return denied();
      const me=await upstream("/api/portal/me",{headers:{Authorization:"Bearer "+session.token}});
      if(me.status===401||me.status===403||me.status===404)return denied();
      if(!me.ok)throw Error();
      const profile=await me.json(), name=safeName(profile?.business?.name);
      if(profile?.ok!==true||profile?.business?.id!==session.business_id||!name)return denied();
      const raw=Buffer.from(JSON.stringify({id:session.business_id,name,exp:Math.floor(now()/1000)+ttl,
        nonce:randomBytes(12).toString("hex"),
        ...(readiness ? {proof:seal(secret,session.token,session.business_id)} : {})})).toString("base64url");
      res.setHeader("Set-Cookie",cookie(raw+"."+sign(secret,raw),ttl));
      return reply(res,200,{ok:true});
    }catch{return reply(res,502,{error:"Accesso DavverooPay non disponibile. Riprova più tardi."});}
  };
}
