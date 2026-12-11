import test from "node:test";
import assert from "node:assert/strict";
import { createPartnerAdmin } from "../api/partner-admin.js";

const origin = "https://expopay.test";
const env = {
  EXPOPAY_ADMIN_ORIGIN: origin,
  EXPOPAY_ADMIN_EMAIL: "admin@example.test",
  EXPOPAY_ADMIN_ACCESS_CODE: "a1".repeat(32),
  EXPOPAY_ADMIN_SESSION_SECRET: "ab".repeat(32),
  EXPOPAY_STRIPE_SECRET_KEY: "sk_test_mockKey",
};
const future = 1_800_000_000_000;

async function invoke(handler, { method = "GET", cookie, body, requestOrigin = origin } = {}) {
  const headers = {};
  const res = {
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    removeHeader(name) { delete headers[name.toLowerCase()]; },
    end(data) { this.data = JSON.parse(data); },
  };
  await handler({ method, headers: { origin: requestOrigin, "content-type": "application/json", cookie }, body }, res);
  return { status: res.statusCode, data: res.data, headers };
}

async function signIn(handler) {
  const login = await invoke(handler, { method: "POST", body: { action: "login", email: env.EXPOPAY_ADMIN_EMAIL, code: env.EXPOPAY_ADMIN_ACCESS_CODE } });
  assert.equal(login.status, 200);
  assert.match(login.headers["set-cookie"], /^__Host-expopay_admin=/);
  assert.match(login.headers["set-cookie"], /Path=\/; Max-Age=3600; HttpOnly; SameSite=Strict; Secure$/);
  return login.headers["set-cookie"].split(";")[0];
}

test("missing admin configuration fails closed; login and API require a valid session", async () => {
  const off = createPartnerAdmin({ env: {} });
  assert.equal((await invoke(off)).status, 503);
  const admin = createPartnerAdmin({ env, now: () => future, request: () => assert.fail("unexpected Stripe access") });
  assert.equal((await invoke(admin)).status, 401);
  assert.equal((await invoke(admin, { method: "POST", body: { action: "login", email: env.EXPOPAY_ADMIN_EMAIL, code: "ff".repeat(32) } })).status, 401);
  assert.equal((await invoke(admin, { method: "POST", body: { action: "login", email: "wrong@example.test", code: env.EXPOPAY_ADMIN_ACCESS_CODE } })).status, 401);
  assert.equal((await invoke(admin, { method: "POST", requestOrigin: "https://other.example", body: { action: "login", email: env.EXPOPAY_ADMIN_EMAIL, code: env.EXPOPAY_ADMIN_ACCESS_CODE } })).status, 403);
});

test("logout clears the browser cookie; expired session is rejected", async () => {
  let time = future;
  const admin = createPartnerAdmin({ env: {...env, EXPOPAY_STRIPE_SECRET_KEY: ""}, now: () => time });
  const cookie = await signIn(admin);
  assert.deepEqual((await invoke(admin, { cookie })).data, { configured: false, partners: [] });
  const out = await invoke(admin, { method: "POST", cookie, body: { action: "logout" } });
  assert.match(out.headers["set-cookie"], /Max-Age=0/);
  time += 3600_000;
  assert.equal((await invoke(admin, { cookie })).status, 401);
});

test("a live key stays disabled and is never sent to Stripe", async () => {
  const admin = createPartnerAdmin({ env: {...env, EXPOPAY_STRIPE_SECRET_KEY: "sk_live_mockKey"}, now: () => future, request: () => assert.fail("unexpected Stripe access") });
  const cookie = await signIn(admin);
  assert.equal((await invoke(admin, { cookie })).data.configured, false);
  assert.equal((await invoke(admin, { method: "POST", cookie, body: { action: "create" } })).status, 503);
});

test("creates a Stripe Express test partner, reads status, and reuses an existing partner", async () => {
  let partner;
  let creates = 0;
  const admin = createPartnerAdmin({
    env, now: () => future, request: async (url, opts) => {
      assert.equal(new URL(url).origin, "https://api.stripe.com");
      assert.equal(opts.headers.Authorization, "Bearer sk_test_mockKey");
      if (opts.method === "POST") {
        creates++;
        const form = opts.body;
        assert.equal(form.get("type"), "express");
        assert.equal(form.get("country"), "IT");
        assert.equal(form.get("email"), "partner@example.com");
        assert.equal(form.get("business_profile[name]"), "Negozio Demo");
        assert.match(opts.headers["Idempotency-Key"], /^expopay-dojo-[a-f0-9]{64}$/);
        partner = { id: "acct_demo1", country: "IT", email: form.get("email"), metadata: {
          expopay_source: form.get("metadata[expopay_source]"),
          expopay_partner_key: form.get("metadata[expopay_partner_key]"),
          expopay_partner_name: form.get("metadata[expopay_partner_name]"),
          expopay_partner_city: form.get("metadata[expopay_partner_city]"),
          expopay_partner_phone: form.get("metadata[expopay_partner_phone]"),
        }};
        return Response.json(partner);
      }
      return Response.json({ data: [{ id: "acct_other", email: "private@example.com" }, ...(partner ? [partner] : [])], has_more: false });
    }
  });
  const cookie = await signIn(admin);
  const body = { action: "create", name: " Negozio Demo ", email: "PARTNER@example.com", city: "Cosenza", phone: "+39 0984 123456", confirmed: true };
  assert.equal((await invoke(admin, { method: "POST", cookie, body: {...body, confirmed: false} })).status, 400);
  assert.equal((await invoke(admin, { method: "POST", cookie, body: {...body, phone: "non valido"} })).status, 400);
  const result = await invoke(admin, { method: "POST", cookie, body });
  assert.equal(result.status, 201);
  assert.equal(result.data.partner.status, "pending");
  const duplicate = await invoke(admin, { method: "POST", cookie, body });
  assert.equal(duplicate.data.existing, true);
  assert.equal(creates, 1);
  partner.charges_enabled = true;
  partner.payouts_enabled = true;
  partner.capabilities = {transfers:"active"};
  partner.metadata.expopay_business_access_v1 = "9".repeat(64);
  const list = await invoke(admin, { cookie });
  assert.deepEqual(list.data.partners, [{ id: "acct_demo1", name: "Negozio Demo", email: "partner@example.com", country: "IT",
    city: "Cosenza", phone: "+39 0984 123456", accessEnabled: true, checkoutReady: true, status: "active" }]);
  assert.match(list.headers["cache-control"], /no-store/);
});

test("issues a customer link from a Connect partner with the DavverooPay Klarna fee", async () => {
  const id = "cs_test_abcdefghijklmnop";
  const env2 = {...env, EXPOPAY_CUSTOMER_ORIGIN:origin};
  let calls = 0;
  let transfers = "active";
  const admin = createPartnerAdmin({ env:env2, now:() => future, request:async (url, opts) => {
    assert.equal(opts.headers.Authorization, "Bearer sk_test_mockKey");
    if (url.endsWith("/accounts/acct_test")) return Response.json({id:"acct_test",charges_enabled:true,capabilities:{transfers},metadata:{expopay_source:"expopay-dojo",expopay_partner_name:"Punto Test"}});
    if (url.includes("limit=100")) return Response.json({data:[{id,livemode:false,currency:"eur",amount_total:10000,payment_status:"paid",metadata:{source:"expopay-klarna"}}]});
    assert.match(url,/\/checkout\/sessions$/); calls++;
    assert.equal(opts.body.get("line_items[0][price_data][unit_amount]"),"10000");
    assert.equal(opts.body.get("payment_intent_data[application_fee_amount]"),"639");
    assert.equal(opts.body.get("payment_intent_data[transfer_data][destination]"),"acct_test");
    assert.equal(opts.body.get("payment_method_types[0]"),"klarna");
    assert.equal(opts.body.get("payment_method_types[1]"),null);
    assert.match(opts.headers["Idempotency-Key"],/^expopay-klarna-/);
    return Response.json({id,livemode:false,currency:"eur",amount_total:10000,status:"open",payment_status:"unpaid",
      metadata:{source:"expopay-klarna",description:"Test 100",merchant:"Punto Test"},url:"https://checkout.stripe.com/c/pay/"+id});
  }});
  const cookie = await signIn(admin);
  const body = {action:"create-payment",amountCents:10000,partnerId:"acct_test",email:"cliente@example.com",
    description:"Test 100",idempotency:"12345678-4321-1234-1234-123456789012",confirmed:true};
  const created = await invoke(admin,{method:"POST",cookie,body});
  assert.equal(created.status,201);
  assert.equal(created.data.payment.link,origin+"/clienti?pagamento="+id);
  assert.equal(created.data.payment.status,"pending");
  transfers="inactive";
  assert.equal((await invoke(admin,{method:"POST",cookie,body})).status,422);
  assert.equal(calls,1);
  assert.equal((await invoke(admin,{method:"POST",cookie,body:{action:"list-payments"}})).data.payments[0].status,"paid");
});

test("never falls back to the generic Davveroo Stripe key", async () => {
  const admin = createPartnerAdmin({env:{...env,EXPOPAY_STRIPE_SECRET_KEY:"",STRIPE_SECRET_KEY:"sk_test_wrongAccount"},
    request:()=>assert.fail("should not use Davveroo key")});
  const cookie=await signIn(admin);
  assert.equal((await invoke(admin,{cookie})).data.configured,false);
});

test("links an existing Connect account without creating or replacing a Stripe account", async () => {
  const accountId = "acct_ExistingPartner";
  const platformId = "acct_ExpoPlatform";
  const email = "partner@example.com";
  const account = {id:accountId, country:"IT", email, metadata:{reference:"existing-value"}};
  let updates = 0;
  let accessible = true;
  const admin = createPartnerAdmin({
    env, now:() => future, request:async (url, opts) => {
      const path = new URL(url).pathname;
      if (path === "/v1/account") return Response.json({id:platformId});
      if (path === "/v1/accounts") {
        assert.equal(opts.method, undefined, "linking must never create a Stripe account");
        return Response.json({data:[account]});
      }
      assert.equal(path, "/v1/accounts/" + accountId);
      if (!accessible) return Response.json({}, {status:404});
      if (opts.method === "POST") {
        updates++;
        for (const [field, value] of opts.body) {
          const key = /^metadata\[([^\]]+)\]$/.exec(field)?.[1];
          assert.ok(key?.startsWith("expopay_"));
          account.metadata[key] = value;
        }
      }
      return Response.json(account);
    },
  });
  const cookie = await signIn(admin);
  const body = {action:"link-account", accountId, email, name:"Attività esistente", confirmed:true};
  const link = (overrides = {}) => invoke(admin, {method:"POST", cookie, body:{...body,...overrides}});
  assert.equal((await invoke(admin, {method:"POST", body})).status,401);
  assert.equal((await link({accountId:"not-an-account"})).status,400);
  assert.equal((await link({accountId:platformId})).status,422);
  assert.equal((await link({email:"different@example.com"})).status,422);
  accessible = false;
  assert.equal((await link()).status,422);
  accessible = true;
  account.metadata.expopay_source = "other-registry";
  assert.equal((await link()).status,409);
  delete account.metadata.expopay_source;
  assert.equal(updates,0);
  const linked = await link();
  assert.equal(linked.status,201);
  assert.equal(linked.data.partner.id,accountId);
  assert.equal(linked.data.partner.checkoutReady,false);
  assert.equal(account.metadata.reference,"existing-value");
  assert.equal((await link()).data.existing,true);
  assert.equal((await link({accountId:"acct_AnotherPartner"})).status,409);
  assert.equal(updates,1);
});
