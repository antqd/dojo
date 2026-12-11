import QRCode from "qrcode";
import "./partner-admin.css";

const endpoint = "/api/partner-admin";
const byId = (id) => document.getElementById(id);
const login = byId("login");
const form = byId("partner-form");
const logout = byId("logout");
const panel = byId("panel");
const fields = byId("partner-fields");
const summary = byId("summary");
const list = byId("partners");
const reload = byId("reload");
const states = { pending: "Da completare", verification: "In verifica", active: "Attivo" };

function notice(text = "", error = false) {
  const node = byId("message");
  node.hidden = !text;
  node.textContent = text;
  node.classList.toggle("error", error);
}

async function api(body) {
  const response = await fetch(endpoint, {
    credentials: "same-origin",
    cache: "no-store",
    ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "Servizio non disponibile. Riprova.");
    error.status = response.status;
    throw error;
  }
  return data;
}

function view(signedIn, showLogin = !signedIn) {
  panel.hidden = !signedIn;
  logout.hidden = !signedIn;
  byId("login-panel").hidden = !showLogin;
  if (!signedIn) {
    form.reset();
    fields.disabled = true;
    list.replaceChildren();
    hidePaymentPanel();
    clearInvite();
  }
}

const noteBusiness = (text) => notice(text);
function clearInvite(){
  const input=byId("business-invite-token");
  input.value="";input.type="password";byId("business-invite-email").textContent="";
  byId("business-invite").hidden=true;
}
byId("show-business-token").addEventListener("click",()=>{
  const node=byId("business-invite-token");node.type=node.type==="password"?"text":"password";
});
let liveMode = location.hostname === "www.expopay.it";
function renderPartners(partners, businessEnabled) {
  list.replaceChildren();
  for (const partner of partners) {
    const row = document.createElement("li");
    const title = document.createElement("strong");
    title.textContent = partner.name || "Partner";
    const tag = document.createElement("span");
    tag.className = "status";
    tag.textContent = states[partner.status] || "Stato non disponibile";
    const detail = document.createElement("p");
    detail.textContent = [partner.email, partner.country, partner.id].filter(Boolean).join(" · ");
    row.append(title, tag, detail);
    if (businessEnabled) {
      for (const [action,text] of [["issue-business-access","Genera codice attività"],["revoke-business-access","Revoca accesso"]]) {
        const button=document.createElement("button");button.type="button";button.className="quiet";button.textContent=text;
        button.addEventListener("click",async()=>{
          if(!window.confirm(text+" per "+(partner.name||"questo partner")+"? I codici precedenti non saranno più validi."))return;
          clearInvite();button.disabled=true;
          try {
            const result=await api({action,partnerId:partner.id,confirmed:true});
            if(action==="issue-business-access"){
              byId("business-invite-email").textContent="Email attività: "+result.email;
              byId("business-invite-token").value=result.token;
              byId("business-invite").hidden=false;
              byId("business-invite").scrollIntoView();
              noteBusiness("Codice generato. Nessuna email inviata.");
            } else noteBusiness("Accesso revocato.");
          }catch(error){if(error.status===401)view(false);notice(error.message,true);}
          finally{button.disabled=false;}
        });
        row.append(button);
      }
    }
    list.append(row);
  }
  summary.textContent = partners.length === 0 ? "Nessun partner registrato." : `${partners.length} partner registrati.`;
}

async function refresh(clear = true) {
  if (clear) notice();
  reload.disabled = true;
  fields.disabled = true;
  try {
    const data = await api();
    view(true);
    liveMode = data.mode === "live";
    byId("admin-mode").textContent = liveMode ? "Produzione" : "Ambiente di test";
    byId("register-description").textContent = liveMode
      ? "Crea un conto Stripe Express. L’attività completerà la verifica su Stripe."
      : "Crea un conto Stripe Express in modalità test.";
    byId("register-confirm").textContent = liveMode ? "Confermo la creazione del conto live" : "Confermo la creazione del conto di test";
    showPaymentPanel(data);
    if (!data.configured) {
      summary.textContent = "Configurazione Stripe ExpoPay incompleta.";
      list.replaceChildren();
      return;
    }
    renderPartners(data.partners, data.businessEnabled === true);
    fields.disabled = false;
  } catch (error) {
    view(error.status === 502, error.status === 401 || error.status === 503);
    if (error.status !== 401) notice(error.message, true);
    if (error.status === 502) {
      list.replaceChildren();
      summary.textContent = "Elenco non disponibile.";
    }
  } finally {
    reload.disabled = false;
  }
}

login.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = login.querySelector("button");
  button.disabled = true;
  const code = byId("code");
  try {
    await api({ action: "login", email: byId("admin-email").value, code: code.value });
    login.reset();
    await refresh();
  } catch (error) {
    code.value = "";
    notice(error.message, true);
  } finally {
    button.disabled = false;
  }
});

logout.addEventListener("click", async () => {
  logout.disabled = true;
  try {
    await api({ action: "logout" });
    view(false);
    notice();
  } catch (error) {
    notice(error.message, true);
  } finally {
    logout.disabled = false;
  }
});

reload.addEventListener("click", () => void refresh());
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (fields.disabled) return;
  const input = new FormData(form);
  fields.disabled = true;
  reload.disabled = true;
  logout.disabled = true;
  notice();
  try {
    const result = await api({ action: "create", name: input.get("name"), email: input.get("email"), confirmed: input.get("confirm") === "on" });
    form.reset();
    notice(result.existing ? "Questo partner risulta già registrato." : "Partner registrato su Stripe.");
    await refresh(false);
  } catch (error) {
    if (error.status === 401) view(false);
    else fields.disabled = false;
    notice(error.message, true);
  } finally {
    reload.disabled = false;
    logout.disabled = false;
  }
});

const paymentForm = byId("payment-form");
const paymentFields = byId("payment-fields");
const paymentSelect = byId("partner");
const paymentList = byId("payment-list");
const paymentsSummary = byId("payments-summary");
const paymentPanel = byId("payments-admin");
const paymentLinkPanel = byId("payment-link-panel");
const paymentLink = byId("payment-link");
const qr = byId("payment-qr");
const paymentReload = byId("refresh-payments");
let formAttempt = null;
let paymentWorking = false;
let paymentEpoch = 0;
const money = new Intl.NumberFormat("it-IT", {style:"currency",currency:"EUR"});
const orderStatus = {paid:"Pagato",pending:"In attesa",processing:"In verifica",expired:"Scaduto"};

function hidePaymentPanel() {
  paymentPanel.hidden = true;
  paymentEpoch++;
  paymentForm.reset();
  paymentFields.disabled = true;
  formAttempt = null;
  paymentLink.value = "";
  paymentLinkPanel.hidden = true;
  qr.hidden = true;
  qr.removeAttribute("src");
  paymentList.replaceChildren();
}
function showPaymentPanel(data) {
  if (!data.configured || !data.checkoutEnabled) { hidePaymentPanel(); return; }
  const wasHidden = paymentPanel.hidden;
  paymentPanel.hidden = false;
  const current = paymentSelect.value;
  const eligible = data.partners.filter(partner => partner.checkoutReady);
  paymentSelect.replaceChildren(new Option("Seleziona un partner", ""));
  for (const partner of eligible) paymentSelect.add(new Option(partner.name || partner.id, partner.id));
  if (eligible.some(partner => partner.id === current)) paymentSelect.value = current;
  paymentFields.disabled = !eligible.length || paymentWorking;
  if (wasHidden) void loadPayments();
}
async function loadPayments() {
  const viewId = paymentEpoch;
  paymentReload.disabled = true;
  try {
    const data = await api({action:"list-payments"});
    if (viewId !== paymentEpoch) return;
    paymentList.replaceChildren();
    for (const payment of data.payments) {
      const row = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = payment.description;
      const description = document.createElement("p");
      description.textContent = [payment.merchant, money.format(payment.amountCents / 100), orderStatus[payment.status]].filter(Boolean).join(" · ");
      const open = document.createElement("button");
      open.type = "button";
      open.className = "quiet";
      open.textContent = "Mostra link e QR";
      open.addEventListener("click", () => void showPaymentLink(payment));
      row.append(title, description, open);
      paymentList.append(row);
    }
    const available = paymentSelect.options.length > 1;
    paymentsSummary.textContent = (available ? "" : "Serve un partner Connect abilitato. ") +
      (data.payments.length ? "Ultimi pagamenti di prova." : "Nessun pagamento di prova.") +
      (data.partial ? " L’elenco mostra solo le sessioni più recenti." : "");
  } catch (error) {
    if (viewId !== paymentEpoch) return;
    if (error.status === 401) view(false);
    notice(error.message, true);
  } finally { paymentReload.disabled = false; }
}
async function showPaymentLink(payment) {
  const viewId = paymentEpoch;
  paymentLink.value = payment.link;
  paymentLinkPanel.hidden = false;
  qr.hidden = true;
  qr.removeAttribute("src");
  try {
    const src = await QRCode.toDataURL(payment.link, {width:160,margin:1});
    if (viewId === paymentEpoch && paymentLink.value === payment.link) { qr.src = src; qr.hidden = false; }
  } catch { /* The link remains available. */ }
}
paymentReload.addEventListener("click", () => void loadPayments());
byId("copy-payment").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(paymentLink.value); notice("Link copiato."); }
  catch { paymentLink.select(); }
});
paymentForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (paymentWorking || paymentFields.disabled) return;
  const input = new FormData(paymentForm);
  const raw = String(input.get("amount")).trim();
  if (!/^\d+(?:[,.]\d{1,2})?$/.test(raw)) { notice("Inserisci un importo in euro, per esempio 99,90.", true); return; }
  const [whole, cents = ""] = raw.replace(",",".").split(".");
  const data = {action:"create-payment",amountCents:Number(whole)*100+Number(cents.padEnd(2,"0")),
    partnerId:input.get("partner"), description:input.get("description"), email:input.get("email"), confirmed:input.get("confirm")==="on"};
  const fingerprint = JSON.stringify(data);
  if (!formAttempt || formAttempt.fingerprint !== fingerprint) formAttempt = {fingerprint,id:crypto.randomUUID()};
  const viewId = paymentEpoch;
  paymentWorking = true;
  paymentFields.disabled = true;
  reload.disabled = true;
  logout.disabled = true;
  notice();
  try {
    const result = await api({...data, idempotency:formAttempt.id});
    if (viewId !== paymentEpoch) return;
    formAttempt = null;
    paymentForm.reset();
    await showPaymentLink(result.payment);
    notice("Link Klarna di test pronto.");
    await loadPayments();
  } catch (error) {
    if (error.status === 401) view(false);
    notice(error.message, true);
  } finally {
    paymentWorking = false;
    paymentFields.disabled = paymentPanel.hidden || paymentSelect.options.length <= 1;
    reload.disabled = false;
    logout.disabled = false;
  }
});
void refresh();
