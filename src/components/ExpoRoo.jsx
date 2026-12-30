import { useLocation } from "react-router-dom";
import RooAssistant from "./RooAssistant.jsx";

const pages = {
  "/": ["ExpoPay", "ExpoPay affianca le attività con POS Dojo, pagamenti rateali e soluzioni digitali.", "/contact-form", "Contatta ExpoPay"],
  "/compiler-dojo": ["Attivazione Dojo", "Compila i dati dell’attività e le firme richieste per preparare e inviare il modulo di attivazione Dojo.", "/compiler-dojo", "Apri il modulo"],
  "/contact-form": ["Contatti", "Compila il modulo di contatto per inviare una richiesta al team ExpoPay.", "/contact-form", "Vai ai contatti"],
  "/form-partner-manager": ["Partner manager", "Compila la scheda partner con le informazioni richieste per essere ricontattato.", "/form-partner-manager", "Apri la scheda partner"],
  "/compileradesione": ["Adesione", "Completa il modulo di adesione con i dati richiesti e segui le istruzioni della pagina.", "/compileradesione", "Apri l’adesione"],
  "/compilazione-mandato-energy-planner": ["Mandato Payment Planner", "Compila il mandato e apponi le firme richieste prima dell’invio.", "/compilazione-mandato-energy-planner", "Apri il mandato"],
  "/comparazione-estratto-ai": ["Comparazione estratto", "Carica l’estratto richiesto e segui le istruzioni per richiedere la comparazione delle commissioni.", "/comparazione-estratto-ai", "Apri la comparazione"],
};

function answer(message, page) {
  const text = message.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
  if (/che pagina|quale pagina|dove sono/.test(text)) return { text: `Sei nella pagina «${page[0]}».` };
  if (/ciao|salve|buongiorno/.test(text)) return { text: "Ciao! Come posso aiutarti con ExpoPay?" };
  if (/commission|estratto|confront|comparazion|risparm/.test(text)) return { text: pages["/comparazione-estratto-ai"][1], href: "/comparazione-estratto-ai", label: "Apri la comparazione" };
  if (/partner|consulente|agente/.test(text)) return { text: pages["/form-partner-manager"][1], href: "/form-partner-manager", label: "Diventa partner" };
  if (/contatt|assisten|support|problema/.test(text)) return { text: pages["/contact-form"][1], href: "/contact-form", label: "Contatta ExpoPay" };
  if (/mandato|planner/.test(text)) return { text: pages["/compilazione-mandato-energy-planner"][1], href: "/compilazione-mandato-energy-planner", label: "Apri il mandato" };
  if (/rate|rateal|rateizz/.test(text)) return { text: "ExpoPay presenta soluzioni per offrire pagamenti in tre rate. Per condizioni e disponibilità contatta il team.", href: "/contact-form", label: "Contatta ExpoPay" };
  if (/dojo|pos|attiv/.test(text)) return { text: pages["/compiler-dojo"][1], href: "/compiler-dojo", label: "Attiva Dojo" };
  if (/come funziona|come faccio|cosa faccio/.test(text)) return { text: page[1], href: page[2], label: page[3] };
  if (/expopay|servizi|cosa fate/.test(text)) return { text: pages["/"][1], href: "/contact-form", label: "Contatta ExpoPay" };
  return { text: "Posso aiutarti con POS Dojo, pagamenti a rate, comparazione delle commissioni, adesione e contatti." };
}

export default function ExpoRoo() {
  const { pathname } = useLocation();
  const page = pages[pathname];
  if (!page) return null;
  return <RooAssistant key={pathname} modelUrl={`${import.meta.env.BASE_URL}roo.glb`}
    greeting="Ciao! Ti serve una mano con ExpoPay?" scopeLabel={page[0]}
    suggestions={["Come attivo Dojo?", "Come confronto le commissioni?", "Come vi contatto?"]}
    onReply={({ message }) => answer(message, page)} />;
}
