# Incassi Klarna ExpoPay

In produzione, l’amministratore registra un nuovo conto Stripe Express su `/admin`, genera il codice attività e lo consegna all’esercente. L’esercente entra su `/business` con l’email registrata e il codice ExpoPay, poi completa la verifica sul sito Stripe. La revoca del codice invalida anche le sessioni attività già aperte.

Quando Stripe abilita il conto, l’esercente inserisce prodotto e importo e genera un link condivisibile. Il destinatario apre il link senza account ExpoPay o Davveroo. ExpoPay verifica il destinatario Connect prima di creare il checkout e prima di inviare il cliente a Stripe. Il checkout offre solo Klarna e l’esercente consulta lo stato dal proprio pannello o da Stripe.

Configurazione Vercel Production del flusso ExpoPay indipendente:

- `EXPOPAY_ADMIN_ORIGIN`, `EXPOPAY_ADMIN_EMAIL`, `EXPOPAY_ADMIN_ACCESS_CODE` e `EXPOPAY_ADMIN_SESSION_SECRET` governano l’accesso admin.
- `EXPOPAY_STRIPE_SECRET_KEY` e `EXPOPAY_LIVE_STRIPE_PLATFORM_ID` identificano la piattaforma live ExpoPay. Una chiave con restrizioni deve consentire la gestione dei conti Connect, la creazione dei link di onboarding e la lettura e creazione delle sessioni Checkout.
- `EXPOPAY_INDEPENDENT_SESSION_SECRET` abilita il portale indipendente e firma sessioni e link. La rotazione invalida codici, sessioni e link emessi prima della rotazione.
- `EXPOPAY_INDEPENDENT_PAYMENTS=1` abilita la generazione e l’apertura dei link ExpoPay. Disabilitarlo blocca le nuove aperture da ExpoPay. Una sessione Stripe già aperta segue le regole e la scadenza di Stripe.

I link storici nominativi continuano a usare `/clienti` e le rispettive impostazioni. Il portale indipendente registra i nuovi esercenti nei metadati dei conti Stripe ExpoPay. Le credenziali attività e i conti DavverooPay restano nel loro sistema.

## Flusso precedente e conti DavverooPay

- Usa il login attività DavverooPay e il profilo verificato. Il back-end ExpoPay ricava il conto Connect da `/api/portal/stripe/summary?limit=1` con il token Davveroo server-side protetto nella sessione. Non importa storico, saldo o conto dal browser, e non modifica il database Davveroo.
- Per creare una sessione legge il conto piattaforma e il conto Connect con la chiave ExpoPay. Se l'ID piattaforma non coincide, la connessione non è accessibile o il conto non riceve pagamenti/trasferimenti/accrediti, interrompe senza alternativo o ripiego.
- Checkout mostra soltanto Klarna; le opzioni e il numero di rate spettano a Klarna. Il link è per l'account cliente Davveroo indicato, stato letto da Stripe, importo in euro, formula commissione come nel flusso DavverooPay.
- Production non è abilitata dal deploy. Prima di attivare gli incassi: ruotare la chiave live già condivisa e salvare solo quella nuova in Vercel; verificare la piattaforma e la compatibilità dei conti Connect DavverooPay; completare la riconciliazione degli eventi e il piano rimborsi. Configurare il segreto cliente separato e l’origine pubblica, poi eseguire un collaudo autorizzato. Il mobile non è incluso nell’attivazione. In Production, EXPOPAY_LIVE_ENABLED=1 ed EXPOPAY_LIVE_SCOPE=eligible aprono il checkout solo ai conti abilitati e verificati a ogni accesso al pannello e alla creazione del link. I conti compatibili con il flusso DavverooPay continuano a essere rilevati automaticamente.
- L’interruttore `EXPOPAY_LIVE_ENABLED` è spento se assente. A interruttore spento il portale business resta accessibile e non crea sessioni; le operazioni in corso vanno sorvegliate dalla Dashboard Stripe fino all’introduzione della riconciliazione indipendente. Non usare il riepilogo delle 100 sessioni come libro contabile.


## Conti su una piattaforma Stripe separata

Se DavverooPay non può leggere un conto collegato a ExpoPay, il suo riepilogo non è una prova che manchi il collegamento su ExpoPay. Una volta verificata l’identità della stessa attività sia in DavverooPay sia nella piattaforma ExpoPay, l’operatore può salvare in Vercel Production `EXPOPAY_CONNECT_DESTINATIONS` come JSON, per esempio `[[123,"acct_ExampleConnect"]]`. Il browser non può scegliere la destinazione. Il pannello autenticato mostra il proprio ID DavverooPay se il conto non è pronto.

Il collegamento vale soltanto per l’ID attività autenticato, viene ricontrollato presso Stripe ExpoPay prima di creare una sessione e non modifica il backend DavverooPay. Non associarlo per nome, non usare l’account della piattaforma stessa e non collegare uno stesso conto a due attività. Se il collegamento esplicito non supera la verifica, non ripiegare su un altro conto. Le attività senza collegamento esplicito mantengono il flusso automatico, senza poter usare una destinazione già riservata a un’altra attività. Il collegamento non accende gli incassi.
