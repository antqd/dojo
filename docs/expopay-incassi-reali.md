# ExpoPay: preparazione degli incassi reali

Il deploy non attiva gli incassi. Il web supporta l’idoneità automatica dei conti Connect DavverooPay (vedi [configurazione](../business/incassi-klarna.md)); l’app mobile accetta ancora solo sessioni di test.

## 1. Decisione da chiudere

Confermare chi vende al cliente e quale soggetto compare su estratto conto e documenti: la piattaforma oppure il singolo partner. Confermare la stessa scelta per rimborsi, contestazioni e commissione. La versione di prova usa destination charges senza `on_behalf_of`, che secondo Stripe rende la piattaforma merchant of record. Non trasferire questa scelta al live senza verificarla con il responsabile commerciale e Stripe. Se il partner deve essere il venditore, scegliere un tipo di pagamento supportato da Klarna che esponga correttamente il partner. Se il caso è il QR alla cassa, verificare esplicitamente con il fornitore l'idoneità del canale.

- [Stripe: merchant of record](https://docs.stripe.com/connect/merchant-of-record)
- [Stripe: Klarna, Paesi e opzioni di pagamento](https://docs.stripe.com/payments/klarna)

## 2. Chiavi e verifica su un conto reale

Revocare la chiave live esposta e aggiornare le eventuali integrazioni che la utilizzano. Non copiarti dietro impostazioni o chiavi di DavverooPay e non mettere segreti nelle app. Iniziare con **un** partner reale verificato, con Klarna e il modello di incasso concordato.

Si può eseguire un controllo in sola lettura **dopo** la rotazione della chiave. Fornire `EXPOPAY_STRIPE_LIVE_READ_KEY` tramite un gestore segreti locale con permessi limitati alle letture necessarie; non è la chiave di esecuzione del checkout. Usare gli ID conto dalla Dashboard, verificarli con il titolare del progetto e inserire solo questi due ID nel comando:

```sh
node scripts/check-expopay-live.mjs acct_PIATTAFORMA acct_PARTNER
node --test tests/check-expopay-live.test.mjs
```

Il controllo legge la piattaforma e un singolo conto Connect. Non crea pagamenti né conti, non salva dati e non stampa la chiave o le risposte integrali. Un esito positivo non certifica Klarna, la disponibilità delle tre rate o una transazione. Una capacità Klarna non visibile sul partner non equivale a indisponibilità: dipende anche dal modello Connect scelto.

## 3. Implementazione prima di aprire il live

- Separare piattaforma, chiavi, account partner, sessioni e URL test/live. Attivazione server-side disabilitata per impostazione predefinita. Il controllo automatico non sostituisce il collaudo con un partner reale prima dell’apertura. Autorizzare gli operatori per ruolo; proteggere login e creazione link da abusi, con limiti persistenti.
- Verificare lo stato presso Stripe; collegare un webhook con firma e corpo originale, persistenza idempotente e riconciliazione. Non considerare riuscito un pagamento solo perché arriva il redirect. Registrare lo stato senza affidarsi alla pagina visitata dal cliente.
- Verificare che identità cliente, importo, valuta, partner destinatario e commissione corrispondano in ogni passaggio. Definire rimborsi completi/parziali, eventuale storno del trasferimento, contestazioni e monitoraggio.
- Aggiornare separatamente il mobile, oggi limitato a `cs_test_*`. Le tre rate dipendono da Klarna: se l'esclusività è un requisito, non aprire ai clienti finché il fornitore non la conferma.
- [Stripe: firme webhook](https://docs.stripe.com/webhooks/signature) · [Stripe: confermare ed evadere ordini Checkout](https://docs.stripe.com/payments/checkout/fulfill-orders)

## 4. Collaudo e apertura

1. Anteprima con partner sandbox: un successo, un annullamento, scadenza, utente diverso, doppi tentativi, evento ritentato e rimborso; controllare Stripe e il pannello.
2. Quando pronto e autorizzato, un solo pilota controllato: verificare chi risulta venditore, addebito, accredito e riconciliazione. Non aprire link reali a tutti i partner prima di questo controllo.
3. Interruttore di arresto: bloccare la creazione/apertura di nuovi checkout senza spegnere la ricezione degli eventi relativi ai pagamenti già in corso.
