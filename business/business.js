import QRCode from "qrcode";
import "../admin/partner-admin.css";

const byId=id=>document.getElementById(id);
const login=byId("login"), payment=byId("payment");
const euro=new Intl.NumberFormat("it-IT",{style:"currency",currency:"EUR"});
const labels={pending:"In attesa",processing:"In elaborazione",expired:"Scaduto",paid:"Pagato"};
let requestId=null, lastPayload=null, mode="test";
const publicSite=location.hostname==="www.expopay.it";
const accessLink = new URLSearchParams(location.hash.slice(1)).get("accesso");
if (accessLink !== null) {
  byId("access-help").textContent = "Accedi con l’email attività e la password che hai ricevuto.";
  byId("token-label").textContent = "Password";
  byId("token").maxLength = 128;
}
byId("environment-badge").textContent=publicSite?"ExpoPay":"Ambiente di test";
function note(message="",error=false){
  const n=byId("notice");n.hidden=!message;n.textContent=message;n.classList.toggle("error",error);
}
async function api(body){
  const r=await fetch("/api/business-portal",{cache:"no-store",credentials:"same-origin",...(body&&{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)
  })});
  const data=await r.json().catch(()=>({}));
  if(!r.ok) throw Object.assign(new Error(data.error||"Servizio non disponibile."),{status:r.status});
  return data;
}
function signedIn(ok,allowLogin=true){
  byId("access").hidden=ok||!allowLogin;byId("private-area").hidden=!ok;byId("leave").hidden=!ok;
  if(!ok){mode="test";byId("environment-badge").textContent=publicSite?"ExpoPay":"Ambiente di test";login.reset();payment.reset();byId("result").hidden=true;byId("payment-link").value="";
    byId("qr").removeAttribute("src");byId("qr").hidden=true;byId("open-payment").removeAttribute("href");
    byId("payments").replaceChildren();requestId=lastPayload=null;}
}
function safePortal(value){
  try{const u=new URL(value);
    if(u.origin!==location.origin || u.username || u.password || u.hash)return null;
    if(mode==="independent")return u.pathname==="/api/expopay-pay" &&
      /^\?session=cs_live_[a-zA-Z0-9]{10,150}&proof=[A-Za-z0-9_-]{43}$/.test(u.search) ? u.href : null;
    return u.pathname==="/clienti" &&
    (mode==="live"?/^\?pagamento=cs_live_[a-zA-Z0-9]{10,150}$/:/^\?pagamento=cs_test_[a-zA-Z0-9]{10,150}$/).test(u.search) && !u.hash ? u.href : null;}catch{return null;}
}
async function history(){
  const {payments,partial}=await api({action:"list"});
  const list=byId("payments");list.replaceChildren();
  byId("history-summary").textContent=partial?"Mostra i tuoi pagamenti tra le ultime 100 sessioni ExpoPay.":payments.length?"Pagamenti recenti.":"Nessun pagamento trovato.";
  for(const p of payments){
    const row=document.createElement("li"), label=document.createElement("strong"), status=document.createElement("p");
    label.textContent=p.description;status.textContent=euro.format(p.amountCents/100)+" · "+(labels[p.status]||"Non disponibile");
    row.append(label,status);
    const url=safePortal(p.link);
    if(url&&p.status==="pending"){const a=document.createElement("a");a.href=url;a.textContent="Apri link per cliente";row.append(a);}
    list.append(row);
  }
}
function handle(error){
  if(error.status===401)signedIn(false);
  if(error.status===503)signedIn(false,false);
  note(error.message,true);
}
async function refresh(afterLogin = false){
  try{
    const p=await api();signedIn(true);byId("company").textContent=p.name;
    if(p.mode==="shared"){
      byId("environment-badge").textContent="Accesso DavverooPay";
      const explanations={
        missing:"Nell’anagrafica DavverooPay di questa attività non è associato un conto Stripe Connect.",
        mapping:"DavverooPay non ha restituito un conto Connect valido per questa attività. Controlla l’anagrafica in admin.",
        davveroo_not_visible:"Il conto associato non risulta accessibile a DavverooPay su Stripe Connect.",
        not_visible:"Il conto associato non risulta accessibile all’account Stripe di ExpoPay.",
        country:"Il conto Connect associato non è registrato in Italia.",
        stripe_incomplete:"Stripe vede il conto Connect, ma incassi, trasferimenti o accrediti non sono ancora tutti attivi.",
        configuration:"La configurazione dei conti ExpoPay non è valida. Contatta l’amministratore.",
        unavailable:"Non siamo riusciti a verificare lo stato del conto. Riprova con Aggiorna stato.",
        verified_closed:"Il conto Connect è stato verificato. Gli incassi Klarna sono ancora disattivati.",
      };
      const explanation=explanations[p.reason]??"Hai effettuato l’accesso con DavverooPay. Gli incassi ExpoPay non sono ancora abilitati.";
      byId("connection").textContent=Number.isSafeInteger(p.businessId)?explanation+" ID attività DavverooPay: "+p.businessId+".":explanation;
      byId("connect").hidden=true;byId("factory").hidden=true;byId("history").hidden=true;return;
    }
    mode=p.mode==="independent"?"independent":p.mode==="live"?"live":"test";
    byId("customer-field").hidden = mode === "independent";
    byId("customer").required = mode !== "independent";
    byId("customer").disabled = mode === "independent";
    if(mode==="independent"){
      byId("payment-confirm-text").textContent="Confermo di creare un link reale, solo Klarna.";
      byId("connection").textContent=!p.checkoutReady
        ? (p.canOnboard?"Completa la configurazione su Stripe per abilitare i pagamenti.":"Stripe non ha confermato il conto Connect dell’attività.")
        : (p.paymentsEnabled?"Incassi Klarna abilitati.":"Conto verificato. Gli incassi Klarna sono disattivati.");
      byId("connect").hidden=!p.canOnboard;
      byId("factory").hidden=byId("history").hidden=!(p.checkoutReady&&p.paymentsEnabled);
      if(p.checkoutReady&&p.paymentsEnabled)await history();
      return;
    }
    byId("payment-confirm-text").textContent=mode==="live"?"Confermo di creare un link di pagamento reale, solo Klarna.":"Confermo che è un pagamento di test.";
    if(mode==="live"){
      byId("environment-badge").textContent="Incassi Klarna";
      byId("connection").textContent="Incassi Klarna abilitati per questa attività.";
      byId("connect").hidden=true;byId("factory").hidden=false;byId("history").hidden=false;await history();return;
    }
    byId("connection").textContent=p.checkoutReady?"Conto Stripe abilitato in modalità test.":"Completa l’attivazione del conto Stripe.";
    byId("connect").hidden=p.checkoutReady;byId("factory").hidden=!(p.checkoutReady&&p.paymentsEnabled);byId("history").hidden=!p.paymentsEnabled;
    if(p.paymentsEnabled)await history();
  }catch(e){if(e.status===401&&!afterLogin){signedIn(false);return;}handle(e);}
}
async function withButton(button,fn){button.disabled=true;note();try{await fn();}catch(e){handle(e);}finally{button.disabled=false;}}
login.addEventListener("submit",e=>{
  e.preventDefault();const data=new FormData(login);
  void withButton(login.querySelector("button"),async()=>{
    const credential = String(data.get("token"));
    const access = accessLink === null ? {token:credential.trim()} : {accessLink, password:credential};
    await api({action:"login",email:data.get("email"),...access});login.reset();await refresh(true);
  });
});
byId("leave").addEventListener("click",e=>void withButton(e.currentTarget,async()=>{await api({action:"logout"});signedIn(false);}));
byId("refresh").addEventListener("click",e=>void withButton(e.currentTarget,()=>refresh()));
byId("connect").addEventListener("click",e=>void withButton(e.currentTarget,async()=>{
  const {url}=await api({action:"onboard"});const dest=new URL(url);
  if(dest.origin!=="https://connect.stripe.com"||dest.username||dest.password||!dest.pathname.startsWith("/setup/"))throw Error("Link Stripe non valido.");
  location.assign(dest.href);
}));
payment.addEventListener("submit",e=>{
  e.preventDefault();
  void withButton(payment.querySelector("button"),async()=>{
    const f=new FormData(payment), match=/^(\d{1,4})(?:[,.](\d{1,2}))?$/.exec(String(f.get("amount")).trim());
    if(!match)throw Error("Inserisci un importo valido, per esempio 100,00.");
    const amountCents=Number(match[1])*100+Number((match[2]||"").padEnd(2,"0"));
    const data={action:"create-payment",amountCents,description:String(f.get("description")).trim(),...(mode!=="independent"&&{email:String(f.get("email")).trim().toLowerCase()}),confirmed:f.get("confirm")==="on"};
    const signature=JSON.stringify(data);
    if(signature!==lastPayload){requestId=crypto.randomUUID();lastPayload=signature;}
    const {payment:created}=await api({...data,idempotency:requestId});
    const url=safePortal(created.link);if(!url)throw Error("Link non valido.");
    byId("payment-link").value=url;byId("open-payment").href=url;byId("result").hidden=false;
    const qr=byId("qr");qr.removeAttribute("src");qr.hidden=true;
    try{qr.src=await QRCode.toDataURL(url,{width:180,margin:1});qr.hidden=false;}catch{}
    payment.reset();requestId=lastPayload=null;
    try{await history();note(mode==="test"?"Link di test creato.":"Link di pagamento creato.");}catch{note("Link creato. Non ho potuto aggiornare lo storico: riprova con «Aggiorna stato».");}
  });
});
void refresh();
