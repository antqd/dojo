import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectPilot } from '../scripts/check-expopay-live.mjs';

const key = 'rk_live_fixtureNotARealSecret';
const platformId = 'acct_platformDemo123';
const partnerId = 'acct_partnerDemo123';
const platform = { object: 'account', id: platformId, charges_enabled: true };
const partner = { object: 'account', id: partnerId, country: 'IT', charges_enabled: true, payouts_enabled: true,
  capabilities: { transfers: 'active', klarna_payments: 'active' }, requirements: { past_due: [], disabled_reason: null } };
const json = (body, status = 200) => Response.json(body, { status });

test('non usa chiavi di prova, chiavi senza restrizioni o ID ambigui', async () => {
  const request = () => assert.fail('API non invocabile con configurazione errata');
  for (const bad of ['', 'rk_test_fixtureNotARealSecret', 'sk_live_fixtureNotARealSecret']) {
    await assert.rejects(inspectPilot({ key: bad, platformId, partnerId, request }), /chiave Stripe live/);
  }
  await assert.rejects(inspectPilot({ key, platformId, partnerId: platformId, request }), /distinti/);
  await assert.rejects(inspectPilot({ key, platformId, partnerId: 'acct_x/../charges', request }), /distinti/);
});

test('usa solo due letture Stripe e non dichiara pronto un checkout', async () => {
  const calls = [];
  const request = async (url, opts) => {
    calls.push(url);
    assert.equal(opts.method, 'GET');
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.headers.Authorization, 'Bearer ' + key);
    return json(calls.length === 1 ? platform : partner);
  };
  const report = await inspectPilot({ key, platformId, partnerId, request });
  assert.deepEqual(calls, ['https://api.stripe.com/v1/account', 'https://api.stripe.com/v1/accounts/' + partnerId]);
  assert.equal(report.controlliContiSuperati, true);
  assert.equal(report.checkoutLiveVerificato, false);
  assert.doesNotMatch(JSON.stringify(report), /rk_live|acct_/);
});

test('blocca una chiave associata alla piattaforma sbagliata prima di leggere il partner', async () => {
  let n = 0;
  await assert.rejects(inspectPilot({ key, platformId, partnerId, request: async () => {
    n++;
    return json({ ...platform, id: 'acct_otherDemo456' });
  } }), /piattaforma ExpoPay attesa/);
  assert.equal(n, 1);
});

test('incassi, trasferimenti o onboarding non pronti restano bloccanti', async () => {
  for (const patch of [{ charges_enabled: false }, { payouts_enabled: false }, { capabilities: { transfers: 'pending' } },
    { requirements: { past_due: ['external_account'], disabled_reason: 'requirements.past_due' } },
    { requirements: {} }, { country: 'FR' }]) {
    const report = await inspectPilot({ key, platformId, partnerId, request: async url =>
      json(url.endsWith('/v1/account') ? platform : { ...partner, ...patch }) });
    assert.equal(report.controlliContiSuperati, false);
  }
});

test('non riporta il contenuto dei messaggi Stripe in caso di errore', async () => {
  await assert.rejects(inspectPilot({ key, platformId, partnerId, request: async () => json({ error: 'non riportarmi' }, 403) }),
    error => /HTTP 403/.test(error.message) && !error.message.includes('non riportarmi'));
});
