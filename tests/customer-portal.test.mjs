import test from "node:test";
import assert from "node:assert/strict";
import { createCustomerPortal } from "../api/customer-portal.js";

const origin = "https://expopay.test";
const host = "https://api.stripe.com/v1/checkout/sessions";
const sessionId = "cs_test_aaaaaaaaaaaaaaaaaaaaaaaa";
const env = { EXPOPAY_CUSTOMER_ORIGIN: origin, EXPOPAY_CUSTOMER_SESSION_SECRET: "ab".repeat(32), STRIPE_SECRET_KEY: "sk_test_mockKey" };
const loginBody = { action: "login", email: " CUSTOMER@example.com ", password: "example-placeholder" };
const authenticatedCustomer = (id = 41) => Response.json({ ok: true, token: "not-shared-with-browser", user: { id, roles: ["customer"] } });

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

async function login(handler) {
  const result = await invoke(handler, {body: loginBody});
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
  assert.deepEqual((await invoke(handler,{cookie})).data,{checkoutEnabled:true,amountCents:9990});
  assert.equal((await invoke(handler,{cookie:cookie.slice(0,-2)+(cookie.endsWith("AA")?"BB":"AA")})).status,401);
  const bad = createCustomerPortal({env,request:async()=>Response.json({ok:true,user:{id:5,roles:["admin"]}})});
  assert.equal((await invoke(bad,{body:loginBody})).status,403);
  const unverified = createCustomerPortal({env,request:async()=>Response.json({ok:false,error:"email_not_verified"},{status:403})});
  assert.match((await invoke(unverified,{body:loginBody})).data.error,/Conferma/);
});

test("creates the server-priced Klarna test session and only reports status to its owner", async () => {
  let owner, created = 0, id = 41, idem;
  const handler = createCustomerPortal({env,request:async (url, opts) => {
    if (url.includes("davveroo.it")) return authenticatedCustomer(id);
    assert.equal(opts.headers.Authorization, "Bearer sk_test_mockKey");
    if (url === host) {
      created++;
      const amount = opts.body.get("line_items[0][price_data][unit_amount]");
      assert.equal(amount,"9990");
      assert.equal(opts.body.get("payment_method_types[0]"),"klarna");
      assert.equal(opts.body.get("customer_email"),null);
      owner = opts.body.get("client_reference_id");
      assert.ok(owner);
      if (idem) assert.equal(opts.headers["Idempotency-Key"],idem);
      idem = opts.headers["Idempotency-Key"];
      return Response.json({livemode:false,url:"https://checkout.stripe.com/c/pay/"+sessionId});
    }
    assert.equal(url, host+"/"+sessionId);
    return Response.json({livemode:false,client_reference_id:owner,metadata:{source:"expopay-customer-test"},payment_status:"paid"});
  }});
  const cookie = await login(handler);
  assert.equal((await invoke(handler,{cookie,body:{action:"checkout"}})).status,400);
  const body = {action:"checkout",confirmed:true,amountCents:1};
  assert.match((await invoke(handler,{cookie,body})).data.url,/checkout.stripe.com/);
  assert.equal((await invoke(handler,{cookie,body})).status,200);
  assert.equal(created,2);
  assert.deepEqual((await invoke(handler,{cookie,body:{action:"status",sessionId}})).data,{paid:true});
  id=42;
  const other = await login(handler);
  assert.equal((await invoke(handler,{cookie:other,body:{action:"status",sessionId}})).status,404);
});

test("rejects live keys and live checkout responses", async () => {
  const live = createCustomerPortal({env:{...env,STRIPE_SECRET_KEY:"sk_live_mockKey"},request:async(url)=>{
    assert.match(url,/davveroo\.it/); return authenticatedCustomer();
  }});
  const cookie = await login(live);
  assert.equal((await invoke(live,{cookie})).data.checkoutEnabled,false);
  assert.equal((await invoke(live,{cookie,body:{action:"checkout",confirmed:true}})).status,503);
  const invalid = createCustomerPortal({env,request:async url=>url.includes("davveroo.it")?authenticatedCustomer():Response.json({livemode:true,url:"https://checkout.stripe.com/c/pay/"+sessionId})});
  const signedIn = await login(invalid);
  assert.equal((await invoke(invalid,{cookie:signedIn,body:{action:"checkout",confirmed:true}})).status,502);
});
