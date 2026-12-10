import { pathToFileURL } from 'node:url';

const accountId = /^acct_[A-Za-z0-9]{8,64}$/;
const liveReadKey = /^rk_live_[A-Za-z0-9]{12,}$/;
const api = 'https://api.stripe.com';

export async function inspectPilot({ key, platformId, partnerId, request = fetch }) {
  // A restricted, read-only key is required by procedure; its permissions
  // are set in Stripe. No create/update/delete method is available here.
  if (!liveReadKey.test(key || '')) throw new Error('Serve una nuova chiave Stripe live con permessi limitati alla lettura.');
  if (!accountId.test(platformId || '') || !accountId.test(partnerId || '') || platformId === partnerId) {
    throw new Error('Indica gli ID di due conti distinti: piattaforma ExpoPay e partner pilota.');
  }
  async function get(path) {
    let response;
    try {
      response = await request(api + path, { method: 'GET', redirect: 'error',
        signal: AbortSignal.timeout(8000), headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' } });
    } catch { throw new Error('Lettura Stripe non riuscita: verifica rete e configurazione.'); }
    if (!response.ok) throw new Error('Lettura Stripe non riuscita (HTTP ' + response.status + '). Controlla account e permessi della chiave.');
    try { return await response.json(); } catch { throw new Error('Risposta Stripe non valida.'); }
  }
  const platform = await get('/v1/account');
  if (platform?.object !== 'account' || platform.id !== platformId) throw new Error('La chiave non appartiene alla piattaforma ExpoPay attesa.');
  const partner = await get('/v1/accounts/' + partnerId);
  if (partner?.object !== 'account' || partner.id !== partnerId) throw new Error('Il conto Connect restituito non corrisponde al partner atteso.');
  const checks = {
    piattaformaAbilitataAgliIncassi: platform.charges_enabled === true,
    partnerItaliano: partner.country === 'IT',
    partnerAbilitatoAgliIncassi: partner.charges_enabled === true,
    trasferimentiPartnerAttivi: partner.capabilities?.transfers === 'active',
    accreditiPartnerAttivi: partner.payouts_enabled === true,
    nessunRequisitoScaduto: Array.isArray(partner.requirements?.past_due) && !partner.requirements.past_due.length,
    partnerNonBloccato: partner.requirements?.disabled_reason === null,
  };
  return { checks, controlliContiSuperati: Object.values(checks).every(Boolean),
    statoKlarnaPartner: ['active', 'inactive', 'pending'].includes(partner.capabilities?.klarna_payments)
      ? partner.capabilities.klarna_payments : 'non rilevato',
    checkoutLiveVerificato: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [platformId, partnerId] = process.argv.slice(2);
    const report = await inspectPilot({ key: process.env.EXPOPAY_STRIPE_LIVE_READ_KEY, platformId, partnerId });
    console.log(JSON.stringify(report, null, 2));
    if (!report.controlliContiSuperati) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
