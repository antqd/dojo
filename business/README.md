# Area attività ExpoPay (test)

DavverooPay registra il partner, gli consegna un codice e il partner accede con email + codice. Nel flusso ExpoPay:
1. In `/admin`, registra un conto Connect di test. Dalla riga del partner genera il codice attività, oppure revocalo. La rigenerazione invalida anche le sessioni precedenti. Nessuna email viene inviata in automatico. Non inviare il codice via chat.
2. In `/business`, l’attività entra con l’email Stripe e il suo codice. Completa l’onboarding direttamente su Stripe e aggiorna lo stato al ritorno.
3. Una volta abilitata, crea link e QR Klarna per un account cliente esistente. Vede solo i propri pagamenti tra le ultime 100 sessioni della piattaforma; la pagina non certifica uno storico contabile completo.
4. Il cliente apre il link nominativo su `/clienti`. Lo stato resta quello di Stripe, non quello del redirect.

Solo Preview protetta con configurazioni admin e clienti complete, stessa origine HTTPS, una chiave Stripe Connect di **test** e un segreto server indipendente `EXPOPAY_BUSINESS_SESSION_SECRET`. Il codice non si salva nel browser né in chiaro su Stripe. I conti Express ExpoPay già creati sono mantenuti: non vengono riutilizzati account o chiavi DavverooPay. Niente pagamenti reali: questa API è bloccata in Production. Per il live restano collaudo con sandbox, controllo dei limiti e riconciliazione/rimborsi.
