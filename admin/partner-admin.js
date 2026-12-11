import QRCode from "qrcode";
import "./partner-admin.css";
import "./registry.css";

const endpoint = "/api/partner-admin";
const byId = (id) => document.getElementById(id);
const login = byId("login");
const form = byId("partner-form");
const logout = byId("logout");
const panel = byId("panel");
const fields = byId("partner-fields");
const connectChoice = byId("connect-choice");
const connectId = byId("connect-id");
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

const registerDialog = byId("register-dialog");
const partnerDialog = byId("partner-dialog");
const newPartner = byId("new-partner");
const search = byId("partner-search");
const statusFilter = byId("status-filter");
const issueAccess = byId("issue-access");
const revokeAccess = byId("revoke-access");
const setPassword = byId("set-password");
const passwordForm = byId("business-password-form");
const passwordField = byId("business-password");
const passwordUrl = byId("business-password-url");
const inviteCode = byId("business-invite-token");
const formatCount = new Intl.NumberFormat("it-IT");
let partners = [];
let businessEnabled = false;
let directoryReady = false;
let selectedPartner = null;
let accessWorking = false;

function messageAt(id, message = "", error = false) {
  const node = byId(id);
  node.textContent = message;
  node.hidden = !message;
  node.classList.toggle("error", error);
}

function clearInvite() {
  inviteCode.value = "";
  inviteCode.type = "password";
  byId("show-business-token").textContent = "Mostra codice";
  byId("business-invite").hidden = true;
}

function view(signedIn, showLogin = !signedIn) {
  panel.hidden = !signedIn;
  logout.hidden = !signedIn;
  byId("admin-mode").hidden = !signedIn;
  byId("login-panel").hidden = !showLogin;
  byId("page-title").textContent = signedIn ? "Esercenti" : "Accesso amministratore";
  byId("page-description").textContent = signedIn
    ? "Registrazioni, accessi attività e stato Stripe Connect."
    : "Accedi per gestire gli esercenti ExpoPay.";
  if (!signedIn) {
    registerDialog.close();
    partnerDialog.close();
    clearInvite();
    selectedPartner = null;
    form.reset();
    fields.disabled = newPartner.disabled = true;
    search.value = statusFilter.value = "";
    partners = [];
    directoryReady = businessEnabled = false;
    list.replaceChildren();
    hidePaymentPanel();
  }
}

function statusBadge(label, style) {
  const badge = document.createElement("span");
  badge.className = "status " + style;
  badge.textContent = label;
  return badge;
}

function addCell(row, text, secondary = "", options = {}) {
  const cell = row.insertCell();
  const primary = document.createElement(options.tag || "span");
  primary.textContent = text || "—";
  if (options.className) primary.className = options.className;
  cell.append(primary);
  if (secondary) {
    const detail = document.createElement("span");
    detail.className = "table-secondary";
    detail.textContent = secondary;
    cell.append(detail);
  }
  return cell;
}

function searchable(value) {
  return String(value || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("it");
}

const accessLabel = partner => !businessEnabled ? "Non disponibile"
  : partner.passwordUrl ? "Password impostata" : partner.accessEnabled ? "Codice emesso" : "Senza accesso";

function closePasswordForm() {
  passwordForm.reset();
  passwordForm.hidden = true;
}

function renderPartners() {
  const active = partners.filter(partner => partner.status === "active").length;
  byId("total-count").textContent = directoryReady ? formatCount.format(partners.length) : "—";
  byId("active-count").textContent = directoryReady ? formatCount.format(active) : "—";
  byId("pending-count").textContent = directoryReady ? formatCount.format(partners.length - active) : "—";
  const terms = searchable(search.value).trim().split(/\s+/).filter(Boolean);
  const filtered = partners.filter(partner => {
    const fields = [partner.name, partner.email, partner.city, partner.phone, partner.id].map(searchable);
    return (!statusFilter.value || partner.status === statusFilter.value) &&
      terms.every(term => fields.some(field => field.includes(term)));
  });
  const fragment = document.createDocumentFragment();
  for (const partner of filtered) {
    const row = document.createElement("tr");
    addCell(row, partner.name, [partner.city, partner.country].filter(Boolean).join(" · "), {tag:"strong",className:"table-main"});
    addCell(row, partner.email, partner.phone);
    addCell(row, partner.id, "", {tag:"code",className:"connect-id"});
    row.insertCell().append(statusBadge(states[partner.status] || "Non disponibile", states[partner.status] ? partner.status : "off"));
    row.insertCell().append(statusBadge(accessLabel(partner), partner.accessEnabled && businessEnabled ? "active" : "off"));
    const button = document.createElement("button");
    button.type = "button";
    button.className = "quiet";
    button.textContent = "Gestisci";
    button.setAttribute("aria-label", "Gestisci " + (partner.name || partner.id));
    button.addEventListener("click", () => openPartner(partner));
    row.insertCell().append(button);
    fragment.append(row);
  }
  list.replaceChildren(fragment);
  byId("table-scroll").hidden = !filtered.length;
  byId("directory-empty").hidden = !directoryReady || filtered.length > 0;
  if (!directoryReady) return;
  summary.textContent = filtered.length === partners.length
    ? (partners.length === 1 ? "1 esercente" : formatCount.format(partners.length) + " esercenti")
    : formatCount.format(filtered.length) + " di " + formatCount.format(partners.length) + " esercenti";
  byId("empty-title").textContent = partners.length ? "Nessun risultato" : "Nessun esercente registrato";
  byId("empty-description").textContent = partners.length
    ? "Cambia i filtri per trovare l’esercente."
    : "Registra la prima attività per creare il suo conto Stripe Connect.";
  const emptyAction = byId("empty-action");
  emptyAction.hidden = !!filtered.length;
  emptyAction.textContent = partners.length ? "Azzera filtri" : "Registra il primo esercente";
}

function renderConnectChoice() {
  const linking = connectChoice.value === "link-account";
  byId("connect-id-field").hidden = !linking;
  connectId.disabled = !linking;
  connectId.required = linking;
  byId("register-confirm").textContent = linking ? "Confermo il collegamento del conto Stripe"
    : byId("admin-mode").textContent === "Produzione" ? "Confermo la creazione del conto live" : "Confermo la creazione del conto di test";
}
connectChoice.addEventListener("change", () => {
  form.elements.confirm.checked = false;
  messageAt("register-error");
  renderConnectChoice();
});

function openRegistration() {
  if (newPartner.disabled) return;
  messageAt("register-error");
  renderConnectChoice();
  registerDialog.showModal();
  connectChoice.focus();
}

function renderPartnerDetails() {
  const partner = selectedPartner;
  byId("partner-title").textContent = partner.name || "Esercente";
  byId("partner-subtitle").textContent = [partner.city, partner.country].filter(Boolean).join(" · ");
  const details = [
    ["Email", partner.email],
    ["Telefono", partner.phone],
    ["ID Stripe Connect", partner.id],
    ["Stato Stripe", states[partner.status]],
    ["Accesso attività", accessLabel(partner)],
  ];
  byId("partner-details").replaceChildren(...details.map(([label, value]) => {
    const item = document.createElement("div");
    const term = document.createElement("dt");
    term.textContent = label;
    const description = document.createElement("dd");
    description.textContent = value || "—";
    item.append(term, description);
    return item;
  }));
  byId("partner-actions").hidden = !businessEnabled;
  issueAccess.textContent = partner.accessEnabled && !partner.passwordUrl ? "Rigenera codice" : "Genera codice attività";
  setPassword.textContent = partner.passwordUrl ? "Reimposta password" : "Imposta password";
  passwordUrl.value = partner.passwordUrl || "";
  byId("business-password-link").hidden = !businessEnabled || !partner.passwordUrl;
  for (const control of [setPassword, passwordField, byId("save-password"), byId("cancel-password")]) {
    control.disabled = accessWorking;
  }
  revokeAccess.hidden = !partner.accessEnabled;
  issueAccess.disabled = accessWorking;
  revokeAccess.disabled = accessWorking;
}

function openPartner(partner) {
  selectedPartner = partner;
  clearInvite();
  closePasswordForm();
  messageAt("partner-message");
  renderPartnerDetails();
  partnerDialog.showModal();
}

async function changeAccess(action, password) {
  if (!selectedPartner || accessWorking) return;
  const revoke = action === "revoke-business-access";
  const savePassword = action === "set-business-password";
  if ((revoke || selectedPartner.accessEnabled) &&
      !window.confirm(revoke
        ? "Revocare l’accesso per questo esercente? Le credenziali e le sessioni attive saranno invalidate."
        : "Sostituire le credenziali di questo esercente? Le credenziali precedenti e le sessioni attive saranno invalidate.")) return;
  clearInvite();
  messageAt("partner-message");
  accessWorking = true;
  renderPartnerDetails();
  try {
    const result = await api({action, partnerId:selectedPartner.id, confirmed:true, ...(savePassword && {password})});
    selectedPartner.accessEnabled = !revoke;
    selectedPartner.passwordUrl = savePassword ? result.url : "";
    if (!revoke && !savePassword) {
      inviteCode.value = result.token;
      byId("business-invite").hidden = false;
    }
    closePasswordForm();
    messageAt("partner-message", revoke ? "Accesso revocato."
      : savePassword ? "Password impostata. Puoi copiare il link di accesso." : "Codice generato. Nessuna email inviata.");
    renderPartners();
  } catch (error) {
    if (error.status === 401) {
      view(false);
      notice(error.message, true);
    } else messageAt("partner-message", error.message, true);
  } finally {
    accessWorking = false;
    if (selectedPartner) renderPartnerDetails();
  }
}

for (const button of document.querySelectorAll("[data-close]")) {
  button.addEventListener("click", () => {
    const dialog = byId(button.dataset.close);
    if (dialog === partnerDialog && accessWorking) return;
    if (dialog === registerDialog && fields.disabled) return;
    dialog.close();
  });
}
partnerDialog.addEventListener("cancel", event => { if (accessWorking) event.preventDefault(); });
partnerDialog.addEventListener("close", () => {
  clearInvite();
  closePasswordForm();
  passwordUrl.value = "";
});
registerDialog.addEventListener("cancel", event => { if (fields.disabled) event.preventDefault(); });
newPartner.addEventListener("click", openRegistration);
search.addEventListener("input", renderPartners);
statusFilter.addEventListener("change", renderPartners);
byId("empty-action").addEventListener("click", () => {
  if (!partners.length) return openRegistration();
  search.value = statusFilter.value = "";
  renderPartners();
  search.focus();
});
issueAccess.addEventListener("click", () => void changeAccess("issue-business-access"));
revokeAccess.addEventListener("click", () => void changeAccess("revoke-business-access"));
setPassword.addEventListener("click", () => {
  messageAt("partner-message");
  passwordForm.hidden = false;
  passwordField.focus();
});
byId("cancel-password").addEventListener("click", () => {
  closePasswordForm();
  setPassword.focus();
});
passwordForm.addEventListener("submit", event => {
  event.preventDefault();
  void changeAccess("set-business-password", passwordField.value);
});
byId("copy-password-link").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(passwordUrl.value);
    messageAt("partner-message", "Link di accesso copiato.");
  } catch {
    passwordUrl.select();
    messageAt("partner-message", "Link selezionato. Copialo dal campo.");
  }
});
byId("show-business-token").addEventListener("click", event => {
  inviteCode.type = inviteCode.type === "password" ? "text" : "password";
  event.currentTarget.textContent = inviteCode.type === "password" ? "Mostra codice" : "Nascondi codice";
});
byId("copy-business-token").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(inviteCode.value);
    messageAt("partner-message", "Codice copiato.");
  } catch {
    inviteCode.type = "text";
    byId("show-business-token").textContent = "Nascondi codice";
    inviteCode.select();
    messageAt("partner-message", "Codice selezionato. Copialo dal campo.");
  }
});

async function refresh(clear = true) {
  if (clear) notice();
  reload.disabled = fields.disabled = newPartner.disabled = true;
  try {
    const data = await api();
    view(true);
    const liveMode = data.mode === "live";
    byId("admin-mode").textContent = liveMode ? "Produzione" : "Ambiente di test";
    byId("register-description").textContent = liveMode
      ? "Crea un conto Express italiano o collega un conto già accessibile a ExpoPay."
      : "Crea o collega un conto Stripe Connect in modalità test.";
    renderConnectChoice();
    showPaymentPanel(data);
    directoryReady = data.configured === true;
    partners = data.partners;
    businessEnabled = data.businessEnabled === true;
    renderPartners();
    if (!directoryReady) summary.textContent = "Configurazione Stripe ExpoPay incompleta.";
  } catch (error) {
    view(error.status === 502, error.status === 401);
    if (error.status !== 401) notice(error.message, true);
    if (error.status === 502) {
      directoryReady = false;
      partners = [];
      renderPartners();
      summary.textContent = "Elenco non disponibile.";
    }
  } finally {
    reload.disabled = false;
    fields.disabled = newPartner.disabled = !directoryReady;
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
  messageAt("register-error");
  try {
    const linking = input.get("connect-choice") === "link-account";
    const result = await api({ action: linking ? "link-account" : "create",
      ...(linking && {accountId:input.get("accountId")}), name: input.get("name"), email: input.get("email"),
      city: input.get("city"), phone: input.get("phone"), confirmed: input.get("confirm") === "on" });
    form.reset();
    registerDialog.close();
    search.value = statusFilter.value = "";
    notice(result.existing ? "L’esercente è già registrato."
      : linking ? "Conto Stripe Connect collegato." : "Esercente registrato su Stripe.");
    await refresh(false);
    if (directoryReady) {
      let partner = partners.find(item => item.id === result.partner.id);
      if (!partner) {
        partner = result.partner;
        partners.unshift(partner);
        renderPartners();
      }
      openPartner(partner);
      if (businessEnabled && !partner.accessEnabled) {
        messageAt("partner-message", "Imposta una password o genera un codice per il primo accesso dell’esercente.");
      }
    }
  } catch (error) {
    if (error.status === 401) {
      view(false);
      notice(error.message, true);
    } else messageAt("register-error", error.message, true);
  } finally {
    fields.disabled = !directoryReady;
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
