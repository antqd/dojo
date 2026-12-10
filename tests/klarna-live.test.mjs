import test from "node:test";
import assert from "node:assert/strict";
import {createBusinessPortal} from "../api/business-portal.js";
import {createCustomerPortal} from "../api/customer-portal.js";
import {customerRef} from "../server/expopay-klarna.js";
import {liveConfig,liveCheckoutUrl,liveOrigin,livePayment,liveSource} from "../server/expopay-klarna-live.js";

const env={VERCEL:"1",VERCEL_ENV:"production",EXPOPAY_SHARED_BUSINESS_SECRET:"1".repeat(64),
  EXPOPAY_CUSTOMER_SESSION_SECRET:"2".repeat(64),EXPOPAY_CUSTOMER_ORIGIN:liveOrigin,
  EXPOPAY_STRIPE_SECRET_KEY:"rk_live_fixtureNeverUsed",EXPOPAY_LIVE_ENABLED:"1",EXPOPAY_LIVE_PILOT_BUSINESS_ID:"42",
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
  const calls=[];
  const request=async(url,options)=>{
    calls.push({url,options});
    if(url.endsWith("/token/login"))return json({ok:true,token:"header.payload.signature",business_id:42,owner_email:merchant.email});
    if(url.endsWith("/portal/me"))return json({ok:true,business:{id:42,name:"Attività Uno"}});
    if(url.includes("/portal/stripe/summary")){
      assert.equal(options.headers.Authorization,"Bearer header.payload.signature");
      return json(config.summary??{ok:true,businessId:42,activities:[{id:42,stripeAccountId:ip}]});
    }
    if(url.endsWith("/api/auth/login"))return json({ok:true,user:{id:7,email:config.buyer??customer.email,roles:["customer"]}});
    if(url.endsWith("/v1/account"))return json({id:config.platform??env.EXPOPAY_LIVE_STRIPE_PLATFORM_ID,charges_enabled:true});
    if(url.endsWith("/v1/accounts/"+ip))return json({id:ip,country:"IT",charges_enabled:true,payouts_enabled:config.payouts!==false,capabilities:{transfers:"active"}});
    if(url.endsWith("/v1/checkout/sessions")||url.endsWith("/v1/checkout/sessions/"+sessionId))return json(config.checkout??li);
    throw Error("not mocked");
  };
  return {calls,business:createBusinessPortal({env:{...env,...config.env},request}),customer:createCustomerPortal({env:{...env,...config.env},request})};
}
async function call(handler,body,cookie=""){
  const res={headers:{},setHeader(k,v){this.headers[k]=v;},removeHeader(){},end(data){this.data=JSON.parse(data);}};
  await handler({method:body?"POST":"GET",headers:{origin:liveOrigin,"content-type":"application/json",cookie},body},res);
  return {status:res.statusCode,data:res.data,cookie:res.headers["Set-Cookie"]?.split(";")[0]};
}

test("abilitazione esplicita, chiave live e un solo pilota sono necessari",()=>{
  assert.equal(liveConfig(env).pilot,42);
  for(const delta of [{EXPOPAY_LIVE_ENABLED:undefined},{EXPOPAY_STRIPE_SECRET_KEY:"sk_test_fixture"},{EXPOPAY_LIVE_PILOT_BUSINESS_ID:"42,43"},{VERCEL_ENV:"preview"},{EXPOPAY_CUSTOMER_SESSION_SECRET:undefined}]){
    assert.equal(liveConfig({...env,...delta}),null);
  }
});
test("checkout live solo Klarna con conto risolto da Davveroo e commissione esistente",async()=>{
  const f=fixtures(), login=await call(f.business,merchant);
  assert.equal(login.status,200);assert.doesNotMatch(login.cookie,/header\.payload|fixture-code/);
  const r=await call(f.business,payment,login.cookie);
  assert.equal(r.status,201);assert.equal(r.data.payment.link,liveOrigin+"/clienti?pagamento="+sessionId);
  const form=f.calls.find(x=>x.url.endsWith("/v1/checkout/sessions")).options.body;
  assert.deepEqual([...form].filter(([key])=>key.startsWith("payment_method_types")),[["payment_method_types[0]","klarna"]]);
  assert.equal(form.get("payment_intent_data[transfer_data][destination]"),ip);
  assert.equal(form.get("payment_intent_data[application_fee_amount]"),"639");
});
test("senza mappatura certa o con conto/piattaforma non abilitati non si crea un checkout",async()=>{
  for(const config of [{summary:{ok:true,businessId:43,activities:[{id:43,stripeAccountId:ip}]}},{platform:"acct_OtherStripe"},{payouts:false}]){
    const f=fixtures(config),{cookie}=await call(f.business,merchant);
    assert.equal((await call(f.business,payment,cookie)).status,422);
    assert.ok(!f.calls.some(x=>x.url.endsWith("/checkout/sessions")));
  }
});
test("pilota diverso e interruttore spento non usano Stripe",async()=>{
  for(const override of [{EXPOPAY_LIVE_PILOT_BUSINESS_ID:"43"},{EXPOPAY_LIVE_ENABLED:"0"}]){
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
