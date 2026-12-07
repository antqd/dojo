import test from "node:test";
import assert from "node:assert/strict";
import { createPartnerAdmin } from "../api/partner-admin.js";

const origin = "https://expopay.test";
const env = {
  EXPOPAY_ADMIN_ORIGIN: origin,
  EXPOPAY_ADMIN_ACCESS_CODE: "a1".repeat(32),
  EXPOPAY_ADMIN_SESSION_SECRET: "ab".repeat(32),
  STRIPE_SECRET_KEY: "sk_test_mockKey",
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
  const login = await invoke(handler, { method: "POST", body: { action: "login", code: env.EXPOPAY_ADMIN_ACCESS_CODE } });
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
  assert.equal((await invoke(admin, { method: "POST", body: { action: "login", code: "ff".repeat(32) } })).status, 401);
  assert.equal((await invoke(admin, { method: "POST", requestOrigin: "https://other.example", body: { action: "login", code: env.EXPOPAY_ADMIN_ACCESS_CODE } })).status, 403);
});

test("logout clears the browser cookie; expired session is rejected", async () => {
  let time = future;
  const admin = createPartnerAdmin({ env: {...env, STRIPE_SECRET_KEY: ""}, now: () => time });
  const cookie = await signIn(admin);
  assert.deepEqual((await invoke(admin, { cookie })).data, { configured: false, partners: [] });
  const out = await invoke(admin, { method: "POST", cookie, body: { action: "logout" } });
  assert.match(out.headers["set-cookie"], /Max-Age=0/);
  time += 3600_000;
  assert.equal((await invoke(admin, { cookie })).status, 401);
});

test("a live key stays disabled and is never sent to Stripe", async () => {
  const admin = createPartnerAdmin({ env: {...env, STRIPE_SECRET_KEY: "sk_live_mockKey"}, now: () => future, request: () => assert.fail("unexpected Stripe access") });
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
        }};
        return Response.json(partner);
      }
      return Response.json({ data: [{ id: "acct_other", email: "private@example.com" }, ...(partner ? [partner] : [])], has_more: false });
    }
  });
  const cookie = await signIn(admin);
  const body = { action: "create", name: " Negozio Demo ", email: "PARTNER@example.com", confirmed: true };
  assert.equal((await invoke(admin, { method: "POST", cookie, body: {...body, confirmed: false} })).status, 400);
  const result = await invoke(admin, { method: "POST", cookie, body });
  assert.equal(result.status, 201);
  assert.equal(result.data.partner.status, "pending");
  const duplicate = await invoke(admin, { method: "POST", cookie, body });
  assert.equal(duplicate.data.existing, true);
  assert.equal(creates, 1);
  partner.charges_enabled = true;
  partner.payouts_enabled = true;
  const list = await invoke(admin, { cookie });
  assert.deepEqual(list.data.partners, [{ id: "acct_demo1", name: "Negozio Demo", email: "partner@example.com", country: "IT", status: "active" }]);
  assert.match(list.headers["cache-control"], /no-store/);
});
