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
const states = { pending: "Da completare", verification: "In verifica", active: "Attivo in test" };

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
  }
}

function renderPartners(partners) {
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
    list.append(row);
  }
  summary.textContent = partners.length === 0 ? "Nessun partner registrato." : `${partners.length} partner in modalità test.`;
}

async function refresh(clear = true) {
  if (clear) notice();
  reload.disabled = true;
  fields.disabled = true;
  try {
    const data = await api();
    view(true);
    if (!data.configured) {
      summary.textContent = "Stripe non configurato. La chiave Stripe di test va aggiunta nelle variabili server.";
      list.replaceChildren();
      return;
    }
    renderPartners(data.partners);
    fields.disabled = false;
  } catch (error) {
    view(error.status === 502, error.status === 401);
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
    await api({ action: "login", code: code.value });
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
    notice(result.existing ? "Questo partner risulta già registrato." : "Partner registrato su Stripe in modalità test.");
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

void refresh();
