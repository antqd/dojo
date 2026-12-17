export async function sendFrontendMail({ body, data }) {
  const res = await fetch("https://api.davveroo.it/api/send-frontend-mail", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body, data }),
  });

  const json = await res.json();

  if (!res.ok && res.status !== 207) {
    throw new Error(json?.failed?.[0]?.error || "Invio email fallito");
  }

  return {
    status: res.status,
    sent: json.sent ?? 0,
    failed: json.failed ?? [],
    recipients: json.recipients ?? [],
    fixedRecipient: json.fixedRecipient,
  };
}
