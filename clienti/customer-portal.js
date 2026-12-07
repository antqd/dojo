import "../admin/partner-admin.css";
import "./customer-portal.css";

const byId = (id) => document.getElementById(id);
const login = byId("login");
const checkout = byId("checkout");
const logout = byId("logout");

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
  checkout.hidden = !signedIn || !canCheckout;
  byId("stripe-off").hidden = !signedIn || canCheckout;
}
async function refresh() {
  try {
    const session = await api();
    showSession(true, session.checkoutEnabled === true);
    const url = new URL(window.location.href);
    const status = url.searchParams.get("esito");
    const id = url.searchParams.get("session_id");
    if (status === "ritorno" && id) {
      window.history.replaceState(null, "", url.pathname);
      try {
        const result = await api({ action: "status", sessionId: id });
        notice(result.paid ? "Pagamento di test confermato da Stripe. Nessun addebito reale." : "Stripe non ha ancora confermato il pagamento di test.");
      } catch (error) { notice(error.message, true); }
    } else if (status === "annullato") {
      window.history.replaceState(null, "", url.pathname);
      notice("Checkout di prova annullato.");
    }
  } catch (error) {
    showSession(false, false, error.status === 401);
    if (error.status !== 401) notice(error.message, true);
  }
}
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
    const value = await api({ action: "checkout", confirmed: new FormData(checkout).get("confirm") === "on" });
    window.location.assign(value.url);
  } catch (error) {
    if (error.status === 401) showSession(false);
    notice(error.message, true);
  } finally { button.disabled = false; }
});
void refresh();
