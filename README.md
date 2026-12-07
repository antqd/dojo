# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
# dojo

## Analisi AI estratto conto

Questa funzionalità aggiunge nella pagina `CompilerDojo` una sezione per:

- caricare un estratto conto;
- impostare istruzioni personalizzate;
- inviare il file a un endpoint backend (`/api/analyze-statement`) che chiama OpenAI in modo sicuro.

### Configurazione ambiente

1. Copia `.env.example` in `.env.local`.
2. Imposta almeno:

- `OPENAI_API_KEY`

Opzionali:

- `OPENAI_MODEL` (default `gpt-4.1-mini`)
- `OPENAI_BANK_STATEMENT_SYSTEM_PROMPT` (istruzioni globali lato server)

### Sicurezza

Non inserire mai la chiave OpenAI nel frontend React. La chiamata verso OpenAI deve passare sempre dal backend/serverless.

## Area partner ExpoPay / Dojo

La pagina `/admin` è separata dal sito pubblico. L'API controlla sempre la
sessione prima di leggere o creare partner. I partner sono salvati come conti
Stripe Connect Express italiani, con metadati ExpoPay. L'elenco rilegge gli
stati da Stripe; non serve un database aggiuntivo per questa prima versione.

Configura **solo lato server** (Vercel → Project Settings → Environment
Variables) le voci di `.env.example`:

- `EXPOPAY_ADMIN_ORIGIN`: origine HTTPS esatta della pagina admin, senza slash
  finale. Per sviluppo locale senza Vercel puoi usare `http://localhost:5173`.
- `EXPOPAY_ADMIN_EMAIL`: email dell’unico amministratore autorizzato.
- `EXPOPAY_ADMIN_ACCESS_CODE` e `EXPOPAY_ADMIN_SESSION_SECRET`: due valori
  **diversi**, generati con `openssl rand -hex 32` una volta per ciascuna voce.
  Il primo è la password da conservare nel password manager; il secondo
  non va condiviso. Ruotarli revoca le sessioni già emesse.
- `EXPOPAY_STRIPE_SECRET_KEY`: chiave server del progetto **Stripe Connect in test**.
  Se usi una chiave con permessi limitati, autorizza lettura e creazione dei
  conti connessi. Non inserire mai chiavi in chat, nel repo o in variabili
  `VITE_*`. L'area è disabilitata finché l'accesso non è configurato e non
  accetta chiavi live. Rilascia una nuova build dopo aver impostato le variabili.

Apri `/admin`, accedi e inserisci ragione sociale ed email. Usa solo dati
fittizi in test. L'API riutilizza il partner se l'email è già registrata e usa
anche una chiave di idempotenza Stripe. Non invia link o email, non raccoglie
documenti e non effettua addebiti. La creazione del conto non equivale al
completamento di onboarding/KYC. Prima di introdurre un flusso di onboarding
per i partner serve un accesso dedicato per il titolare del conto, oppure una
procedura gestita dal team in Stripe. Prima di abilitare l'uso live, definire
ruoli, permessi, tipo di conto/commissioni e procedura Stripe, quindi collaudare
end-to-end. Nessuna configurazione Dojo viene cambiata.

Per sviluppo: esporta le variabili server prima di eseguire `npm run dev:api`,
e avvia `npm run dev` in un secondo terminale. Apri `/admin/`.
Test con Stripe simulato: `node --test tests/partner-admin.test.mjs`.

## Area clienti: prova in tre rate

`/clienti` è separata dall'admin e usa il login clienti già esistente su
`api.davveroo.it`. Non crea un secondo archivio account e non usa Supabase.
Usare solo account Davveroo dedicati al collaudo durante l'anteprima.

Imposta sul server `EXPOPAY_CUSTOMER_ORIGIN` con l'origine HTTPS esatta
(senza slash finale) e `EXPOPAY_CUSTOMER_SESSION_SECRET` con
`openssl rand -hex 32`, distinto dai segreti admin. Per sviluppo locale senza
Vercel l'origine può essere `http://localhost:5173`. La sessione cliente è
separata da quella admin e il token Davveroo non viene esposto al browser.
Per l'anteprima, mantieni Vercel Deployment Protection abilitata. Prima
di esporre il login pubblicamente, applica rate limiting a questo endpoint.

Il checkout usa esclusivamente `EXPOPAY_STRIPE_SECRET_KEY` **di test**
e richiede Klarna abilitata. Non legge la chiave DavverooPay e non
accetta chiavi live. Genera un pagamento dal pannello `/admin`: scegli
un conto Connect creato nel progetto ExpoPay, già abilitato agli incassi
e ai trasferimenti, poi inserisci importo, causale ed email cliente. La
chiave di prova deve poter leggere e creare conti e sessioni Checkout.
Configura entrambi gli accessi sulla stessa origine.

ExpoPay replica il flusso DavverooPay: link o QR, checkout Stripe con
Klarna come unico metodo, Connect destination charge con commissione
calcolata come in DavverooPay (5,99% arrotondato ai centesimi + 0,40 €),
rientro e stato letto da Stripe. Condividi il link ExpoPay, non quello
Stripe: si apre solo con l’account Davveroo associato. Stripe conserva
le sessioni; non vengono scritti ordini sul database DavverooPay.
Le tre rate sono indicative; Klarna decide le opzioni effettive.
Non vengono inviati automaticamente link o email.

Prima del rilascio live servono collaudo con chiave test, onboarding Connect,
configurazione commerciale, webhook per riconciliazione/ascolto degli eventi
e verifica di accesso/limiti. Non basta sostituire la chiave di test con una live.
