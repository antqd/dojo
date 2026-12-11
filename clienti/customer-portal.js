import "../admin/partner-admin.css";
import "./customer-portal.css";

const byId = (id) => document.getElementById(id);
const login = byId("login");
const checkout = byId("checkout");
const logout = byId("logout");
const currentUrl = new URL(window.location.href);
const paymentId = currentUrl.searchParams.get("pagamento");
const cancelled = currentUrl.searchParams.get("esito") === "annullato";
const money = new Intl.NumberFormat("it-IT", {style:"currency",currency:"EUR"});
let checkoutMode = "test";
byId("environment-badge").textContent=location.hostname==="www.expopay.it"?"ExpoPay":"Anteprima · Test";
const statusText = { paid:"Pagamento di test confermato da Stripe. Nessun addebito reale.",
  pending:"Pagamento non ancora completato.", processing:"Pagamento in verifica. Attendi la conferma di Stripe.",
  expired:"Link scaduto. Chiedi un nuovo link al partner." };

function notice(value = "", isError = false) {
  const node = byId("message");
  node.hidden = !value;
  node.textContent = value;
  node.classList.toggle("error", isError);
}
async function api(body) {
  const response = await fetch("/api/customer-portal", {
    credentials: "same-origin", cache: "no-store",
    ...(body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || "Servizio temporaneamente non disponibile.");
    error.status = response.status;
    throw error;
  }
  return result;
}
function showSession(signedIn, canCheckout = false, canLogin = true) {
  logout.hidden = !signedIn;
  byId("login-panel").hidden = signedIn || !canLogin;
  checkout.hidden = true;
  byId("order").hidden = true;
  byId("order-empty").hidden = false;
  if(!signedIn)byId("order-empty").textContent="Apri il link ricevuto dall’attività, poi accedi con l’email indicata.";
  byId("stripe-off").hidden = !signedIn || canCheckout;
}
function renderPayment(payment) {
  byId("order").hidden = false;
  byId("order-empty").hidden = true;
  byId("order-description").textContent = payment.description;
  byId("order-merchant").textContent = payment.merchant;
  byId("order-total").textContent = money.format(payment.amountCents / 100);
  byId("order-status").textContent = (checkoutMode==="live" && payment.status==="paid" ? "Pagamento confermato da Stripe." : statusText[payment.status]) || "Stato non disponibile.";
  const base = Math.floor(payment.amountCents / 3);
  const schedule = byId("schedule");
  schedule.replaceChildren();
  schedule.hidden = checkoutMode === "live";
  if (checkoutMode === "test") [base, base, payment.amountCents - 2*base].forEach((value,i)=>{
    const line=document.createElement("li");
    const label=document.createElement("span");
    const total=document.createElement("strong");
    label.textContent=`${i+1}ª rata`;
    total.textContent=money.format(value/100);
    line.append(label,total);
    schedule.append(line);
  });
  checkout.hidden = payment.status !== "pending";
}
async function refresh() {
  try {
    const session = await api();
    checkoutMode = session.mode === "live" ? "live" : "test";
    byId("checkout-confirm-label").textContent=checkoutMode==="live"?"Continua al pagamento reale con Klarna.":"Continua al checkout di test Klarna, senza addebiti reali.";
    showSession(true, session.checkoutEnabled === true);
    byId("order-empty").textContent=paymentId
      ?"Il link del partner è stato rilevato."
      :"Hai effettuato l’accesso. Per pagare, apri il link ricevuto dall’attività.";
    if(!session.checkoutEnabled)notice();
    if (session.checkoutEnabled && paymentId) {
      try { renderPayment((await api({action:"status",sessionId:paymentId})).payment); notice(); }
      catch (error) { notice(error.message,true); }
    } else if (cancelled) {
      notice("Checkout annullato. Per riprovare riapri il link del partner.");
    }
  } catch (error) {
    showSession(false, false, error.status === 401);
    if (error.status !== 401) notice(error.message, true);
  }
}
byId("refresh-order").addEventListener("click", () => void refresh());
login.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = login.querySelector("button");
  const values = new FormData(login);
  button.disabled = true;
  notice();
  try {
    await api({ action: "login", email: values.get("email"), password: values.get("password") });
    login.reset();
    await refresh();
  } catch (error) {
    byId("password").value = "";
    notice(error.message, true);
  } finally { button.disabled = false; }
});
logout.addEventListener("click", async () => {
  logout.disabled = true;
  try {
    await api({ action: "logout" });
    checkout.reset();
    showSession(false);
    notice();
  } catch (error) { notice(error.message, true); }
  finally { logout.disabled = false; }
});
checkout.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = checkout.querySelector("button");
  button.disabled = true;
  notice();
  try {
    const value = await api({ action: "checkout", sessionId: paymentId, confirmed: new FormData(checkout).get("confirm") === "on" });
    const target=new URL(value.url);
    if(target.origin!=="https://checkout.stripe.com"||target.username||target.password)throw Error("Link Klarna non valido.");
    window.location.assign(target.href);
  } catch (error) {
    if (error.status === 401) showSession(false);
    notice(error.message, true);
  } finally { button.disabled = false; }
});
void refresh();
