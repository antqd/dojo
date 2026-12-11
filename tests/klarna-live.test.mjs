import test from "node:test";
import assert from "node:assert/strict";
import {createBusinessPortal} from "../api/business-portal.js";
import {createCustomerPortal} from "../api/customer-portal.js";
import {customerRef} from "../server/expopay-klarna.js";
import {liveConfig,liveCheckoutUrl,liveOrigin,livePayment,liveSource} from "../server/expopay-klarna-live.js";

const env={VERCEL:"1",VERCEL_ENV:"production",EXPOPAY_SHARED_BUSINESS_SECRET:"1".repeat(64),
  EXPOPAY_CUSTOMER_SESSION_SECRET:"2".repeat(64),EXPOPAY_CUSTOMER_ORIGIN:liveOrigin,
  EXPOPAY_STRIPE_SECRET_KEY:"rk_live_fixtureNeverUsed",EXPOPAY_LIVE_ENABLED:"1",EXPOPAY_LIVE_SCOPE:"eligible",
  EXPOPAY_LIVE_STRIPE_PLATFORM_ID:"acct_ExpoFixture"};
const ip="acct_PartnerFixture",sessionId="cs_live_ExampleNotReal1234";
const merchant={action:"login",token:"fixture-code",email:"owner@example.com"};
const customer={action:"login",email:"buyer@example.com",password:"fixture-password"};
const payment={action:"create-payment",amountCents:10000,description:"Ordine demo",email:customer.email,
  idempotency:"12345678-4321-1234-4321-1234567890ab",confirmed:true,partnerId:"acct_Impostor"};
const li={id:sessionId,livemode:true,currency:"eur",amount_total:10000,payment_method_types:["klarna"],payment_status:"unpaid",status:"open",
  client_reference_id:customerRef(customer.email),metadata:{source:liveSource,business_id:"42",partner_id:ip,description:"Ordine demo",merchant:"Attività Uno"},
  url:"https://checkout.stripe.com/c/pay/"+sessionId};
const json=(value,status=200)=>Response.json(value,{status});
function fixtures(config={}){
  const calls=[], bizId=config.bizId??42, accountId=config.accountId??ip;
  const checkout={...li,metadata:{...li.metadata,business_id:String(bizId),partner_id:accountId}};
  const request=async(url,options)=>{
    calls.push({url,options});
    if(url.endsWith("/token/login"))return json({ok:true,token:"header.payload.signature",business_id:bizId,owner_email:merchant.email});
    if(url.endsWith("/portal/me"))return json({ok:true,business:{id:bizId,name:"Attività Uno"}});
    if(url.includes("/portal/stripe/summary")){
      assert.equal(options.headers.Authorization,"Bearer header.payload.signature");
      return json(config.summary??{ok:true,businessId:bizId,activities:[{id:bizId,stripeAccountId:accountId}]},config.summaryStatus??200);
    }
    if(url.endsWith("/api/auth/login"))return json({ok:true,user:{id:7,email:config.buyer??customer.email,roles:["customer"]}});
    if(url.endsWith("/v1/account"))return json({id:config.platform??env.EXPOPAY_LIVE_STRIPE_PLATFORM_ID,charges_enabled:true});
    if(url.endsWith("/v1/accounts/"+accountId))return config.stripeStatus?json({},config.stripeStatus):json({id:accountId,country:"IT",charges_enabled:true,payouts_enabled:config.payouts!==false,capabilities:{transfers:"active"}});
    if(url.endsWith("/v1/checkout/sessions")||url.endsWith("/v1/checkout/sessions/"+sessionId))return json(config.checkout??checkout);
    throw Error("not mocked");
  };
  return {calls,business:createBusinessPortal({env:{...env,...config.env},request}),customer:createCustomerPortal({env:{...env,...config.env},request})};
}
async function call(handler,body,cookie=""){
  const res={headers:{},setHeader(k,v){this.headers[k]=v;},removeHeader(){},end(data){this.data=JSON.parse(data);}};
  await handler({method:body?"POST":"GET",headers:{origin:liveOrigin,"content-type":"application/json",cookie},body},res);
  return {status:res.statusCode,data:res.data,cookie:res.headers["Set-Cookie"]?.split(";")[0]};
}

test("attivazione globale esplicita e chiave live sono necessarie",()=>{
  assert.equal(liveConfig(env).platform,env.EXPOPAY_LIVE_STRIPE_PLATFORM_ID);
  for(const delta of [{EXPOPAY_LIVE_ENABLED:undefined},{EXPOPAY_STRIPE_SECRET_KEY:"sk_test_fixture"},{EXPOPAY_LIVE_SCOPE:undefined,EXPOPAY_LIVE_PILOT_BUSINESS_ID:"42"},{EXPOPAY_LIVE_STRIPE_PLATFORM_ID:undefined},{VERCEL_ENV:"preview"},{EXPOPAY_CUSTOMER_SESSION_SECRET:undefined}]){
    assert.equal(liveConfig({...env,...delta}),null);
  }
});
test("checkout live solo Klarna con conto risolto da Davveroo e commissione esistente",async()=>{
  const f=fixtures(), login=await call(f.business,merchant);
  assert.equal(login.status,200);assert.doesNotMatch(login.cookie,/header\.payload|fixture-code/);
  assert.equal((await call(f.business,null,login.cookie)).data.checkoutReady,true);
  assert.ok(!f.calls.some(x=>x.options.method==="POST"&&x.url.includes("api.stripe.com")));
  const r=await call(f.business,payment,login.cookie);
  assert.equal(r.status,201);assert.equal(r.data.payment.link,liveOrigin+"/clienti?pagamento="+sessionId);
  const form=f.calls.find(x=>x.url.endsWith("/v1/checkout/sessions")).options.body;
  assert.deepEqual([...form].filter(([key])=>key.startsWith("payment_method_types")),[["payment_method_types[0]","klarna"]]);
  assert.equal(form.get("payment_intent_data[transfer_data][destination]"),ip);
  assert.equal(form.get("payment_intent_data[application_fee_amount]"),"639");
});
test("senza mappatura certa o con conto/piattaforma non abilitati non si crea un checkout",async()=>{
  for(const config of [{summary:{ok:true,businessId:43,activities:[{id:43,stripeAccountId:ip}]}},{platform:"acct_OtherStripe"},{payouts:false},{stripeStatus:404}]){
    const f=fixtures(config),{cookie}=await call(f.business,merchant);
    assert.equal((await call(f.business,null,cookie)).data.checkoutReady,false);
    assert.equal((await call(f.business,payment,cookie)).status,422);
    assert.ok(!f.calls.some(x=>x.url.endsWith("/checkout/sessions")));
  }
});
test("scope non attivo e interruttore spento non usano Stripe",async()=>{
  for(const override of [{EXPOPAY_LIVE_SCOPE:undefined},{EXPOPAY_LIVE_ENABLED:"0"}]){
    const f=fixtures({env:override}),{cookie}=await call(f.business,merchant);
    assert.ok([403,503].includes((await call(f.business,payment,cookie)).status));
    assert.ok(!f.calls.some(x=>x.url.startsWith("https://api.stripe.com")));
  }
});
test("checkout solo nominale e solo se Stripe conferma la sessione live con metodo Klarna",async()=>{
  const f=fixtures(),{cookie}=await call(f.customer,customer);
  assert.equal((await call(f.customer,null,cookie)).data.mode,"live");
  assert.equal((await call(f.customer,{action:"checkout",sessionId,confirmed:true},cookie)).data.url,li.url);
  const wrong="different@example.com",ff=fixtures({buyer:wrong});
  const w=await call(ff.customer,{...customer,email:wrong});
  assert.equal((await call(ff.customer,{action:"status",sessionId},w.cookie)).status,404);
  assert.equal(livePayment({...li,payment_method_types:["klarna","card"]},42),null);
  assert.equal(livePayment({...li,livemode:false},42),null);
  assert.equal(liveCheckoutUrl("https://checkout.stripe.com.evil.example/c/pay/"+sessionId,sessionId),null);
});

test("due attività idonee usano i rispettivi conti senza configurazioni individuali",async()=>{
  for(const [bizId,accountId] of [[42,ip],[43,"acct_SecondPartner"]]){
    const f=fixtures({bizId,accountId}),{cookie}=await call(f.business,merchant);
    assert.equal((await call(f.business,null,cookie)).data.mode,"live");
    assert.equal((await call(f.business,payment,cookie)).status,201);
    const options=f.calls.find(x=>x.url.endsWith("/v1/checkout/sessions")).options;
    assert.equal(options.body.get("payment_intent_data[transfer_data][destination]"),accountId);
    assert.equal(options.body.get("metadata[business_id]"),String(bizId));
    assert.match(options.headers["Idempotency-Key"],new RegExp("^expopay-live-"+bizId+"-"));
    const {cookie:customerCookie}=await call(f.customer,customer);
    assert.equal((await call(f.customer,{action:"checkout",sessionId,confirmed:true},customerCookie)).data.url,li.url);
  }
});
test("la compatibilità viene ricontrollata se cambia dopo aver aperto il pannello",async()=>{
  const config={},f=fixtures(config),{cookie}=await call(f.business,merchant);
  assert.equal((await call(f.business,null,cookie)).data.checkoutReady,true);
  config.payouts=false;
  assert.equal((await call(f.business,payment,cookie)).status,422);
  assert.ok(!f.calls.some(x=>x.url.endsWith("/checkout/sessions")));
});

test("la sola verifica mostra il conto compatibile senza abilitare checkout o storico",async()=>{
  const f=fixtures({env:{EXPOPAY_LIVE_ENABLED:"0",EXPOPAY_LIVE_READINESS:"1",EXPOPAY_CUSTOMER_SESSION_SECRET:undefined}});
  const {cookie}=await call(f.business,merchant);
  assert.equal((await call(f.business,null,cookie)).data.reason,"verified_closed");
  assert.equal((await call(f.business,null,cookie)).data.paymentsEnabled,false);
  assert.equal((await call(f.business,payment,cookie)).status,503);
  assert.equal((await call(f.business,{action:"list"},cookie)).status,503);
  assert.ok(!f.calls.some(x=>x.url.includes("/checkout/sessions")));
});

test("il pannello distingue assenza di collegamento, accesso Stripe e stato non attivo",async()=>{
  for(const [config,reason] of [
    [{summaryStatus:422,summary:{error:"stripe_account_missing"}},"missing"],
    [{summaryStatus:422,summary:{error:"stripe_connect_account_invalid"}},"davveroo_not_visible"],
    [{stripeStatus:404},"not_visible"],
    [{payouts:false},"stripe_incomplete"],
  ]){
    const f=fixtures({...config,env:{EXPOPAY_LIVE_ENABLED:"0",EXPOPAY_LIVE_READINESS:"1"}});
    const {cookie}=await call(f.business,merchant);
    const status=(await call(f.business,null,cookie)).data;
    assert.equal(status.reason,reason);
    assert.equal(status.paymentsEnabled,false);
    assert.ok(!f.calls.some(x=>x.url.includes("/checkout/sessions")));
    assert.doesNotMatch(JSON.stringify(status),/acct_/);
  }
});

test("un conto separato è associato solo all’attività autenticata, senza Stripe DavverooPay",async()=>{
  const {cookie,business,calls}=await (async()=>{
    const f=fixtures({env:{EXPOPAY_CONNECT_DESTINATIONS:JSON.stringify([[42,ip]])},
      summaryStatus:422,summary:{error:"stripe_connect_account_invalid"}});
    return {...f,...await call(f.business,merchant)};
  })();
  assert.equal((await call(business,null,cookie)).data.checkoutReady,true);
  assert.equal((await call(business,payment,cookie)).status,201);
  assert.ok(!calls.some(c=>c.url.includes("/portal/stripe/summary")||c.url.includes("/portal/expopay/connect-destination")));
  const checkout=calls.find(c=>c.url.endsWith("/checkout/sessions"));
  assert.equal(checkout.options.body.get("payment_intent_data[transfer_data][destination]"),ip);
});
test("la destinazione riservata non può essere usata da un’altra attività",async()=>{
  const f=fixtures({bizId:43,env:{EXPOPAY_CONNECT_DESTINATIONS:JSON.stringify([[42,ip]])}});
  const {cookie}=await call(f.business,merchant);
  const state=(await call(f.business,null,cookie)).data;
  assert.equal(state.reason,"mapping");
  assert.equal(state.businessId,43);
  assert.equal((await call(f.business,payment,cookie)).status,422);
  assert.ok(!f.calls.some(c=>c.url.startsWith("https://api.stripe.com")));
});
test("una configurazione ambigua non apre incassi",async()=>{
  for(const rows of [[[42,ip],[43,ip]],[[42,ip],[42,"acct_OtherAccount"]],[[42,env.EXPOPAY_LIVE_STRIPE_PLATFORM_ID]]]){
    const f=fixtures({env:{EXPOPAY_CONNECT_DESTINATIONS:JSON.stringify(rows)}});
    const {cookie}=await call(f.business,merchant);
    assert.equal((await call(f.business,null,cookie)).data.reason,"configuration");
    assert.equal((await call(f.business,payment,cookie)).status,422);
    assert.ok(!f.calls.some(c=>c.url.startsWith("https://api.stripe.com")));
  }
});
test("un collegamento separato non accessibile su Stripe non ripiega su un altro conto",async()=>{
  const f=fixtures({stripeStatus:404,env:{EXPOPAY_CONNECT_DESTINATIONS:JSON.stringify([[42,ip]])}});
  const {cookie}=await call(f.business,merchant);
  assert.equal((await call(f.business,null,cookie)).data.reason,"not_visible");
  assert.equal((await call(f.business,payment,cookie)).status,422);
  assert.ok(!f.calls.some(c=>c.url.endsWith("/checkout/sessions")||c.url.includes("/portal/stripe/summary")));
});

test("il cliente può accedere in produzione anche quando il checkout è spento",async()=>{
  const f=fixtures({env:{EXPOPAY_LIVE_ENABLED:"0"}});
  const login=await call(f.customer,customer);
  assert.equal(login.status,200);
  assert.equal((await call(f.customer,null,login.cookie)).data.checkoutEnabled,false);
  assert.equal((await call(f.customer,{action:"checkout",sessionId,confirmed:true},login.cookie)).status,503);
  assert.ok(!f.calls.some(c=>c.url.startsWith("https://api.stripe.com")));
});
test("il cliente può leggere lo stato, ma non aprire checkout se Stripe non conferma il destinatario",async()=>{
  for(const config of [{stripeStatus:404},{payouts:false}]){
    const f=fixtures(config),{cookie}=await call(f.customer,customer);
    assert.equal((await call(f.customer,{action:"status",sessionId},cookie)).status,200);
    const redirect=await call(f.customer,{action:"checkout",sessionId,confirmed:true},cookie);
    assert.equal(redirect.status,409);
    assert.equal(redirect.data.url,undefined);
    assert.ok(f.calls.every(c=>!c.url.startsWith("https://api.stripe.com")||!c.options.method));
  }
});
