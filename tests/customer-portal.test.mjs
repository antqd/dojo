import test from "node:test";
import assert from "node:assert/strict";
import { createCustomerPortal } from "../api/customer-portal.js";
import { customerRef } from "../server/expopay-klarna.js";

const origin = "https://expopay.test";
const host = "https://api.stripe.com/v1/checkout/sessions";
const sessionId = "cs_test_aaaaaaaaaaaaaaaaaaaaaaaa";
const env = { EXPOPAY_CUSTOMER_ORIGIN: origin, EXPOPAY_CUSTOMER_SESSION_SECRET: "ab".repeat(32), EXPOPAY_STRIPE_SECRET_KEY: "sk_test_mockKey" };
const loginBody = { action: "login", email: " CUSTOMER@example.com ", password: "example-placeholder" };
const authenticatedCustomer = (id = 41) => Response.json({ ok: true, token: "not-shared-with-browser", user: { id, email: id === 41 ? "customer@example.com" : "other@example.com", roles: ["customer"] } });

async function invoke(handler, { body, cookie, requestOrigin = origin } = {}) {
  const headers = {};
  const res = {
    setHeader(name, v) { headers[name.toLowerCase()] = v; },
    removeHeader() {},
    end(value) { this.data = JSON.parse(value); },
  };
  await handler({ method: body ? "POST" : "GET", headers: { origin: requestOrigin, "content-type": "application/json", cookie }, body }, res);
  return { status: res.statusCode, data: res.data, headers };
}

async function login(handler, email = loginBody.email) {
  const result = await invoke(handler, {body: {...loginBody,email}});
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, {ok:true});
  assert.match(result.headers["set-cookie"], /^__Host-expopay_customer=/);
  assert.match(result.headers["set-cookie"], /HttpOnly; SameSite=Lax; Secure/);
  assert.doesNotMatch(result.headers["set-cookie"], /not-shared-with-browser/);
  return result.headers["set-cookie"].split(";")[0];
}

test("unconfigured preview fails closed, and guests cannot start payment", async () => {
  const request = () => assert.fail("unexpected external call");
  assert.equal((await invoke(createCustomerPortal({env:{},request}))).status, 503);
  const handler = createCustomerPortal({env,request});
  assert.equal((await invoke(handler, {body:{action:"checkout",confirmed:true}})).status,401);
  assert.equal((await invoke(handler, {body:loginBody,requestOrigin:"https://other.example"})).status,403);
});

test("customer login goes to Davveroo, non-customer and unverified users are blocked", async () => {
  const handler = createCustomerPortal({env,request:async (url, opts) => {
    assert.equal(url, "https://api.davveroo.it/api/auth/login");
    assert.equal(opts.redirect, "error");
    assert.equal(JSON.parse(opts.body).email, "customer@example.com");
    return authenticatedCustomer();
  }});
  const cookie = await login(handler);
  assert.deepEqual((await invoke(handler,{cookie})).data,{checkoutEnabled:true});
  assert.equal((await invoke(handler,{cookie:cookie.slice(0,-2)+(cookie.endsWith("AA")?"BB":"AA")})).status,401);
  const bad = createCustomerPortal({env,request:async()=>Response.json({ok:true,user:{id:5,email:"customer@example.com",roles:["admin"]}})});
  assert.equal((await invoke(bad,{body:loginBody})).status,403);
  const unverified = createCustomerPortal({env,request:async()=>Response.json({ok:false,error:"email_not_verified"},{status:403})});
  assert.match((await invoke(unverified,{body:loginBody})).data.error,/Conferma/);
});

test("opens only previously created orders owned by the signed-in customer", async () => {
  let id = 41;
  let payment_status = "unpaid";
  let status = "open";
  const handler = createCustomerPortal({env,request:async (url, opts) => {
    if (url.includes("davveroo.it")) return authenticatedCustomer(id);
    assert.equal(opts.headers.Authorization, "Bearer sk_test_mockKey");
    assert.equal(opts.method, undefined);
    assert.equal(url, host+"/"+sessionId);
    return Response.json({id:sessionId,livemode:false,currency:"eur",amount_total:9876, status,
      client_reference_id:customerRef("customer@example.com"),
      metadata:{source:"expopay-klarna",description:"Ordine demo",merchant:"Partner test"},payment_status,
      url:"https://checkout.stripe.com/c/pay/"+sessionId});
  }});
  const cookie = await login(handler);
  assert.equal((await invoke(handler,{cookie,body:{action:"checkout",sessionId}})).status,400);
  const body = {action:"checkout",sessionId,confirmed:true,amountCents:1};
  assert.match((await invoke(handler,{cookie,body})).data.url,/checkout.stripe.com/);
  const detail = await invoke(handler,{cookie,body:{action:"status",sessionId}});
  assert.equal(detail.data.payment.amountCents,9876);
  assert.equal(detail.data.payment.status,"pending");
  status="complete"; payment_status="unpaid";
  assert.equal((await invoke(handler,{cookie,body:{action:"status",sessionId}})).data.payment.status,"processing");
  payment_status="paid";
  assert.equal((await invoke(handler,{cookie,body:{action:"status",sessionId}})).data.payment.status,"paid");
  assert.equal((await invoke(handler,{cookie,body})).status,409);
  id=42;
  const other = await login(handler,"other@example.com");
  assert.equal((await invoke(handler,{cookie:other,body:{action:"status",sessionId}})).status,404);
});

test("rejects live keys and live checkout responses", async () => {
  const live = createCustomerPortal({env:{...env,EXPOPAY_STRIPE_SECRET_KEY:"sk_live_mockKey"},request:async(url)=>{
    assert.match(url,/davveroo\.it/); return authenticatedCustomer();
  }});
  const cookie = await login(live);
  assert.equal((await invoke(live,{cookie})).data.checkoutEnabled,false);
  assert.equal((await invoke(live,{cookie,body:{action:"checkout",sessionId,confirmed:true}})).status,503);
  const invalid = createCustomerPortal({env,request:async url=>url.includes("davveroo.it")?authenticatedCustomer():Response.json({id:sessionId,livemode:true})});
  const signedIn = await login(invalid);
  assert.equal((await invoke(invalid,{cookie:signedIn,body:{action:"checkout",sessionId,confirmed:true}})).status,404);
});
