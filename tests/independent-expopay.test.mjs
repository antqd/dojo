import test from "node:test";
import assert from "node:assert/strict";
import {createPartnerAdmin} from "../api/partner-admin.js";
import {createBusinessPortal} from "../api/business-portal.js";
import {createPaymentRedirect} from "../server/expopay-payment-link.js";

const origin = "https://www.expopay.it";
const email = "owner@example.test";
const accountId = "acct_IndependentFixture";
const platform = "acct_PlatformFixture";
const env = {
  VERCEL_ENV:"production", EXPOPAY_ADMIN_ORIGIN:origin, EXPOPAY_ADMIN_EMAIL:"admin@example.test",
  EXPOPAY_ADMIN_ACCESS_CODE:"a".repeat(64), EXPOPAY_ADMIN_SESSION_SECRET:"b".repeat(64),
  EXPOPAY_INDEPENDENT_SESSION_SECRET:"c".repeat(64), EXPOPAY_STRIPE_SECRET_KEY:"rk_live_Fixture",
  EXPOPAY_LIVE_STRIPE_PLATFORM_ID:platform, EXPOPAY_INDEPENDENT_PAYMENTS:"1",
};

async function call(handler, {body, cookie, url = "/"} = {}) {
  const headers = {};
  const res = {setHeader(name,value){headers[name] = value;}, removeHeader(){}, end(value){this.value = value;}};
  await handler({method:body ? "POST" : "GET", headers:{origin, "content-type":"application/json", cookie}, url, body}, res);
  return {status:res.statusCode, data:headers["Content-Type"]?.startsWith("application/json") ? JSON.parse(res.value) : res.value,
    cookie:headers["Set-Cookie"]?.split(";")[0], location:headers.Location};
}

test("un admin registra un conto indipendente e l’attività crea un link Klarna con destinatario verificato", async () => {
  let account, checkout;
  let ready = false;
  const sessionId = "cs_live_IndependentFixture";
  const stripeUrl = "https://checkout.stripe.com/c/pay/" + sessionId;
  const request = async (url, opts) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.origin, "https://api.stripe.com");
    const path = endpoint.pathname;
    if (path === "/v1/account") return Response.json({id:platform, charges_enabled:true});
    if (path === "/v1/accounts" && opts.method !== "POST") return Response.json({data:account ? [account] : []});
    if (path === "/v1/accounts" && opts.method === "POST") {
      assert.equal(opts.body.get("metadata[expopay_source]"), "expopay-independent");
      account = {id:accountId, country:"IT", email, metadata:{expopay_source:"expopay-independent", expopay_partner_name:"Attività Uno"}};
      return Response.json(account);
    }
    if (path === "/v1/accounts/" + accountId) {
      if (opts.method === "POST") account.metadata.expopay_business_access_v1 = opts.body.get("metadata[expopay_business_access_v1]");
      return Response.json({...account, charges_enabled:ready, payouts_enabled:ready, capabilities:{transfers:ready ? "active" : "pending"}});
    }
    if (path === "/v1/account_links") {
      assert.equal(opts.body.get("account"), accountId);
      return Response.json({url:"https://connect.stripe.com/setup/fixture"});
    }
    if (path === "/v1/checkout/sessions" && opts.method === "POST") {
      assert.equal(opts.body.get("payment_intent_data[transfer_data][destination]"), accountId);
      assert.deepEqual([...opts.body].filter(([key]) => key.startsWith("payment_method_types")), [["payment_method_types[0]","klarna"]]);
      assert.equal(opts.body.get("client_reference_id"), null);
      checkout = {id:sessionId, livemode:true, currency:"eur", amount_total:10000, payment_method_types:["klarna"],
        status:"open", payment_status:"unpaid", url:stripeUrl,
        metadata:{source:opts.body.get("metadata[source]"), partner_id:accountId}};
      return Response.json(checkout);
    }
    if (path === "/v1/checkout/sessions/" + sessionId) return Response.json(checkout);
    assert.fail("Unexpected endpoint " + path);
  };
  const admin = createPartnerAdmin({env,request}), business = createBusinessPortal({env,request}), pay = createPaymentRedirect({env,request});
  assert.equal((await call(admin)).status,401);
  assert.equal((await call(business)).status,401);
  const adminLogin = await call(admin,{body:{action:"login",email:env.EXPOPAY_ADMIN_EMAIL,code:env.EXPOPAY_ADMIN_ACCESS_CODE}});
  const register = await call(admin,{cookie:adminLogin.cookie,body:{action:"create",email,name:"Attività Uno",confirmed:true}});
  assert.equal(register.status,201);
  const invitation = await call(admin,{cookie:adminLogin.cookie,body:{action:"issue-business-access",partnerId:accountId,confirmed:true}});
  assert.equal(invitation.status,200);
  const login = await call(business,{body:{action:"login",email,token:invitation.data.token}});
  assert.equal(login.status,200);
  assert.match(login.cookie,/^__Host-expopay_activity=/);
  const cookie = login.cookie;
  assert.equal((await call(business,{cookie})).data.canOnboard,true);
  assert.equal((await call(business,{cookie,body:{action:"onboard"}})).data.url,"https://connect.stripe.com/setup/fixture");
  const order = {action:"create-payment",amountCents:10000,description:"Prodotto",confirmed:true,
    idempotency:"12345678-4321-1234-4321-1234567890ab",partnerId:platform};
  assert.equal((await call(business,{cookie,body:order})).status,422);
  assert.equal(checkout,undefined);
  ready = true;
  const created = await call(business,{cookie,body:order});
  assert.equal(created.status,201);
  const url = created.data.payment.link;
  assert.equal(new URL(url).pathname,"/api/expopay-pay");
  assert.equal((await call(pay,{url})).location,stripeUrl);
  const unsigned = new URL(url);
  unsigned.searchParams.delete("proof");
  assert.equal((await call(pay,{url:unsigned.href})).status,404);
  ready = false;
  const blocked = await call(pay,{url});
  assert.equal(blocked.status,409);
  assert.equal(blocked.location,undefined);
  const password = "Password-esercente-fixture-25";
  const setPassword = {action:"set-business-password", partnerId:accountId, confirmed:true, password};
  assert.equal((await call(admin,{body:setPassword})).status,401);
  assert.equal((await call(admin,{cookie:adminLogin.cookie,body:{...setPassword,password:"troppo-corta"}})).status,400);
  const credentials = await call(admin,{cookie:adminLogin.cookie,body:setPassword});
  assert.equal(credentials.status,200);
  assert.doesNotMatch(JSON.stringify(credentials.data),new RegExp(password));
  assert.match(account.metadata.expopay_business_access_v1,/^scrypt-v1:[0-9a-f]{32}:[0-9a-f]{64}$/);
  const registry = await call(admin,{cookie:adminLogin.cookie});
  assert.equal(registry.data.partners[0].passwordUrl,credentials.data.url);
  assert.doesNotMatch(JSON.stringify(registry.data),/scrypt-v1/);

  assert.equal((await call(business,{cookie})).status,401);
  assert.equal((await call(business,{body:{action:"login",email,token:invitation.data.token}})).status,401);
  assert.equal((await call(business,{body:{action:"login",email,password}})).status,401);
  const accessLink = new URLSearchParams(new URL(credentials.data.url).hash.slice(1)).get("accesso");
  const passwordLogin = {action:"login",email,accessLink,password};
  assert.equal((await call(business,{body:{...passwordLogin,accessLink:accessLink+"0"}})).status,401);
  assert.equal((await call(business,{body:{...passwordLogin,email:"other@example.test"}})).status,401);
  assert.equal((await call(business,{body:{...passwordLogin,password:password+"0"}})).status,401);
  const passwordSession = await call(business,{body:passwordLogin});
  assert.equal(passwordSession.status,200);
  assert.equal((await call(business,{cookie:passwordSession.cookie})).status,200);

  const changedPassword = password + "-nuova";
  assert.equal((await call(admin,{cookie:adminLogin.cookie,body:{...setPassword,password:changedPassword}})).status,200);
  assert.equal((await call(business,{cookie:passwordSession.cookie})).status,401);
  const updatedSession = await call(business,{body:{...passwordLogin,password:changedPassword}});
  assert.equal(updatedSession.status,200);
  await call(admin,{cookie:adminLogin.cookie,body:{action:"revoke-business-access",partnerId:accountId,confirmed:true}});
  assert.equal((await call(business,{cookie:updatedSession.cookie})).status,401);
  assert.equal((await call(business,{body:{...passwordLogin,password:changedPassword}})).status,401);
});
