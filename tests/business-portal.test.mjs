import test from "node:test";
import assert from "node:assert/strict";
import {createPartnerAdmin} from "../api/partner-admin.js";
import {createBusinessPortal} from "../api/business-portal.js";
import {digestField} from "../server/expopay-business.js";

const origin="https://dojo-preview.example";
const env={
  VERCEL:"1",VERCEL_ENV:"preview",EXPOPAY_ADMIN_ORIGIN:origin,EXPOPAY_CUSTOMER_ORIGIN:origin,
  EXPOPAY_ADMIN_ACCESS_CODE:"a".repeat(64),EXPOPAY_ADMIN_SESSION_SECRET:"b".repeat(64),
  EXPOPAY_BUSINESS_SESSION_SECRET:"c".repeat(64),EXPOPAY_CUSTOMER_SESSION_SECRET:"d".repeat(64),
  EXPOPAY_STRIPE_SECRET_KEY:"rk_test_FixtureNotARealSecret",EXPOPAY_ADMIN_EMAIL:"test-admin@example.com"
};
const a="acct_Partner123",b="acct_Another123",foreign="acct_Foreign123";
const sessionId="cs_test_ExampleABC12345";
const json=(value,status=200)=>Response.json(value,{status});
function merchant(id,email,source="expopay-dojo"){
  return {id,email,country:"IT",charges_enabled:true,payouts_enabled:true,capabilities:{transfers:"active"},
    metadata:{expopay_source:source,expopay_partner_name:"Test partner"}};
}
function scope(){
  const accounts=new Map([[a,merchant(a,"one@example.com")],[b,merchant(b,"two@example.com")],[foreign,merchant(foreign,"foreign@example.com","other")]]);
  const calls=[];
  const payFor=(id,session=sessionId)=>({id:session,livemode:false,amount_total:10000,currency:"eur",status:"open",payment_status:"unpaid",
    url:"https://checkout.stripe.com/c/pay/"+session,metadata:{source:"expopay-klarna",partner_id:id,description:"Prova"}});
  const request=async(url,opts)=>{
    const u=new URL(url),p=u.pathname;
    calls.push({p,opts});
    assert.equal(u.origin,"https://api.stripe.com");
    if (p.startsWith("/v1/accounts/")){
      const acc=accounts.get(p.split("/").pop());
      if(!acc)return json({},404);
      if(opts.method==="POST"){
        const digest=opts.body.get("metadata["+digestField+"]");
        if(digest)acc.metadata[digestField]=digest;else delete acc.metadata[digestField];
      }
      return json(acc);
    }
    if(p==="/v1/account_links") return json({url:"https://connect.stripe.com/setup/test_link"});
    if(p==="/v1/checkout/sessions"&&opts.method==="POST")return json(payFor(opts.body.get("metadata[partner_id]")));
    if(p==="/v1/checkout/sessions")return json({data:[payFor(a),payFor(b,"cs_test_DifferentABC12345")],has_more:true});
    throw Error("wrong test path");
  };
  return {accounts,calls,request, admin:createPartnerAdmin({env,request}),business:createBusinessPortal({env,request})};
}
async function call(handler,body,cookie="",source=origin){
  const res={headers:{},setHeader(k,v){this.headers[k]=v;},removeHeader(){},end(data){this.data=JSON.parse(data);}};
  await handler({method:body?"POST":"GET",headers:{origin:source,"content-type":"application/json",cookie},body},res);
  return {status:res.statusCode,data:res.data,cookie:res.headers["Set-Cookie"]?.split(";")[0],headers:res.headers};
}
async function adminSession(s){
  const r=await call(s.admin,{action:"login",email:env.EXPOPAY_ADMIN_EMAIL,code:env.EXPOPAY_ADMIN_ACCESS_CODE});
  assert.equal(r.status,200);return r.cookie;
}
async function issue(s,id=a){
  const cookie=await adminSession(s);
  return call(s.admin,{action:"issue-business-access",partnerId:id,confirmed:true},cookie);
}
async function login(s,id=a){
  const access=await issue(s,id);
  assert.equal(access.status,200);
  return call(s.business,{action:"login",token:access.data.token,email:access.data.email});
}

test("chiama Stripe solo per la modalità test protetta; produzione, chiave live e segreti riusati sono bloccati",async()=>{
  for(const config of [{VERCEL_ENV:"production"},{VERCEL_ENV:undefined},{EXPOPAY_STRIPE_SECRET_KEY:"sk_live_fixture"},{EXPOPAY_BUSINESS_SESSION_SECRET:env.EXPOPAY_ADMIN_SESSION_SECRET}]){
    const handler=createBusinessPortal({env:{...env,...config},request:()=>assert.fail("no connector")});
    assert.equal((await call(handler)).status,503);
  }
  const s=scope();assert.equal((await call(s.business)).status,401);
  assert.equal((await call(s.business,{action:"login"},"","https://example.com")).status,403);
  assert.equal(s.calls.length,0);
});

test("l’admin genera un codice solo per attività ExpoPay e Stripe conserva solo un digest",async()=>{
  const s=scope();
  assert.equal((await call(s.admin,{action:"issue-business-access",partnerId:a,confirmed:true})).status,401);
  assert.equal((await issue(s,foreign)).status,404);
  const r=await issue(s);
  assert.equal(r.status,200);
  assert.match(r.data.token,/^acct_Partner123\.[a-f\d]{64}$/);
  assert.equal(r.data.url,origin+"/business");
  const persisted=s.accounts.get(a).metadata[digestField];
  assert.match(persisted,/^[a-f\d]{64}$/);
  assert.ok(!r.data.token.endsWith(persisted));
});

test("email e token corretti aprono la sezione privata; ruotare o revocare invalida le sessioni",async()=>{
  const s=scope();const first=await issue(s);
  assert.equal((await call(s.business,{action:"login",token:first.data.token,email:"two@example.com"})).status,401);
  const r=await call(s.business,{action:"login",token:first.data.token,email:first.data.email});
  assert.equal(r.status,200);
  assert.match(r.headers["Set-Cookie"],/HttpOnly; SameSite=Lax; Secure/);
  const me=await call(s.business,null,r.cookie);
  assert.deepEqual(me.data,{name:"Test partner",checkoutReady:true,paymentsEnabled:true});
  const fresh=await login(s);
  assert.equal((await call(s.business,null,r.cookie)).status,401);
  const admin=await adminSession(s);
  assert.equal((await call(s.admin,{action:"revoke-business-access",partnerId:a,confirmed:true},admin)).status,200);
  assert.equal((await call(s.business,null,fresh.cookie)).status,401);
});

test("l’area registra l’onboarding e gli incassi solo per il partner autenticato",async()=>{
  const s=scope();const {cookie}=await login(s);
  const onboard=await call(s.business,{action:"onboard",partnerId:b},cookie);
  assert.equal(onboard.data.url,"https://connect.stripe.com/setup/test_link");
  const onboardingCall=s.calls.find(x=>x.p==="/v1/account_links");
  assert.equal(onboardingCall.opts.body.get("account"),a);
  assert.equal(onboardingCall.opts.body.get("return_url"),origin+"/business?stripe=return");
  const order=await call(s.business,{action:"create-payment",partnerId:b,amountCents:10000,email:"buyer@example.com",description:"Prova",
    confirmed:true,idempotency:"12345678-4321-1234-4321-1234567890ab"},cookie);
  assert.equal(order.status,201);
  const paymentCall=s.calls.find(x=>x.p==="/v1/checkout/sessions");
  assert.equal(paymentCall.opts.body.get("payment_intent_data[transfer_data][destination]"),a);
  assert.equal(paymentCall.opts.body.get("payment_method_types[0]"),"klarna");
  assert.equal(paymentCall.opts.body.get("payment_intent_data[application_fee_amount]"),"639");
  const log=await call(s.business,{action:"list",partnerId:b},cookie);
  assert.deepEqual(log.data.payments.map(p=>p.id),[sessionId]);
  assert.equal(log.data.partial,true);
});

test("conto non abilitato non può creare pagamenti",async()=>{
  const s=scope();const {cookie}=await login(s);
  s.accounts.get(a).charges_enabled=false;
  assert.equal((await call(s.business,{action:"create-payment"},cookie)).status,422);
  assert.ok(!s.calls.some(x=>x.p==="/v1/checkout/sessions"));
});
