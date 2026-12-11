import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { liveOrigin, stripePlatformConfig } from "./expopay-klarna-live.js";
import { accountPattern, normalizedEmail, stripeKey, validEmail } from "./expopay-klarna.js";

const tokenPattern = /^(acct_[a-zA-Z0-9]{3,100})\.([0-9a-f]{64})$/;
const digestPattern = /^[0-9a-f]{64}$/;
const passwordPattern = /^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{64})$/;
const deriveKey = promisify(scrypt);
const scryptOptions = {N:32768, r:8, p:3, maxmem:64 * 1024 * 1024};
export const merchantSource = "expopay-dojo";
export const digestField = "expopay_business_access_v1";
export const ttl = 3600;

export function businessConfig(env) {
  if (env.VERCEL_ENV === "production") {
    const stripe = stripePlatformConfig(env);
    const secret = env.EXPOPAY_INDEPENDENT_SESSION_SECRET;
    if (!stripe || !digestPattern.test(secret || "") ||
        [env.EXPOPAY_ADMIN_ACCESS_CODE, env.EXPOPAY_ADMIN_SESSION_SECRET, env.EXPOPAY_SHARED_BUSINESS_SECRET,
          env.EXPOPAY_CUSTOMER_SESSION_SECRET, env.EXPOPAY_BUSINESS_SESSION_SECRET].includes(secret)) return null;
    return {
      ...stripe, origin: liveOrigin, secret, live: true,
      source: "expopay-independent",
      payments: env.EXPOPAY_INDEPENDENT_PAYMENTS === "1",
    };
  }
  try {
    if (env.VERCEL && env.VERCEL_ENV !== "preview") return null;
    const origin = new URL(env.EXPOPAY_ADMIN_ORIGIN);
    const local = !env.VERCEL && origin.protocol === "http:" && ["localhost", "127.0.0.1"].includes(origin.hostname);
    const secret = env.EXPOPAY_BUSINESS_SESSION_SECRET;
    const key = stripeKey(env);
    if ((!local && origin.protocol !== "https:") || origin.origin !== env.EXPOPAY_ADMIN_ORIGIN ||
        !digestPattern.test(secret || "") || !key ||
        [env.EXPOPAY_ADMIN_ACCESS_CODE, env.EXPOPAY_ADMIN_SESSION_SECRET, env.EXPOPAY_CUSTOMER_SESSION_SECRET].includes(secret)) return null;
    return { origin: origin.origin, secret, key, local, payments: env.EXPOPAY_CUSTOMER_ORIGIN === origin.origin };
  } catch { return null; }
}

const hmac = (cfg, ...parts) => createHmac("sha256", Buffer.from(cfg.secret, "hex"))
  .update(JSON.stringify([cfg.origin, ...parts])).digest("hex");
const same = (a,b) => digestPattern.test(a ?? "") && digestPattern.test(b ?? "") &&
  timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
export const accessDigest = (cfg, id, email, random) => hmac(cfg,"access",id,email,random);
export const currentDigest = (account) => account?.metadata?.[digestField] ?? "";
export function credentialMode(account) {
  const digest = currentDigest(account);
  if (passwordPattern.test(digest)) return "password";
  return digestPattern.test(digest) ? "code" : null;
}
export function validBusinessPassword(password) {
  return typeof password === "string" && password.length >= 16 && password.length <= 128 &&
    !/[\u0000-\u001f\u007f]/.test(password) && password.trim().length >= 16;
}

const accessLinkProof = (cfg, id) => hmac(cfg, "password-link", id);
export function passwordLoginLink(cfg, id) {
  return cfg.origin + "/business#accesso=" + id + "." + accessLinkProof(cfg, id);
}
export function passwordAccountId(cfg, locator) {
  const match = identifyToken(locator);
  if (!match || match[1] === cfg.platform || !same(match[2], accessLinkProof(cfg, match[1]))) return null;
  return match[1];
}
export const isPartner = (account, id, cfg) => id !== cfg?.platform && accountPattern.test(id || "") && account?.id === id && !account.deleted &&
  account.country === "IT" && account.metadata?.expopay_source === (cfg?.source ?? merchantSource);

export function createAccess(cfg, account) {
  const email = normalizedEmail(account?.email);
  if (!isPartner(account, account?.id, cfg) || !validEmail(email)) return null;
  const random = randomBytes(32).toString("hex");
  return { email, token: account.id + "." + random, digest: accessDigest(cfg, account.id, email, random) };
}
async function passwordHash(cfg, id, email, password, salt) {
  const input = hmac(cfg, "business-password", id, email, password);
  const key = await deriveKey(input, Buffer.from(salt, "hex"), 32, scryptOptions);
  return key.toString("hex");
}

export async function createPasswordDigest(cfg, account, password) {
  const email = normalizedEmail(account?.email);
  if (!isPartner(account, account?.id, cfg) || !validEmail(email) || !validBusinessPassword(password)) return null;
  const salt = randomBytes(16).toString("hex");
  return "scrypt-v1:" + salt + ":" + await passwordHash(cfg, account.id, email, password, salt);
}

export async function checkBusinessPassword(cfg, account, email, password) {
  if (!isPartner(account, account?.id, cfg) || normalizedEmail(account.email) !== email ||
      !validBusinessPassword(password)) return false;
  const match = passwordPattern.exec(currentDigest(account));
  if (!match) return false;
  return same(match[2], await passwordHash(cfg, account.id, email, password, match[1]));
}

export function identifyToken(token) {
  return typeof token === "string" && tokenPattern.exec(token);
}
export function checkAccess(cfg, account, email, random) {
  return isPartner(account, account?.id, cfg) && normalizedEmail(account.email) === email &&
    same(currentDigest(account), accessDigest(cfg, account.id, email, random));
}

export const cookieName = cfg => cfg.live ? "__Host-expopay_activity" : cfg.local ? "expopay_business_local" : "__Host-expopay_business";
export const businessCookie = (cfg, value, age) => cookieName(cfg) + "=" + value + "; Path=/; Max-Age=" + age +
  "; HttpOnly; SameSite=Lax" + (cfg.local ? "" : "; Secure");
export function makeSession(cfg, account, now) {
  const body = account.id + "." + (Math.floor(now()/1000) + ttl) + "." + randomBytes(16).toString("hex");
  return body + "." + hmac(cfg,"session",body,currentDigest(account),normalizedEmail(account.email));
}
export function inspectSession(cfg, cookie, now) {
  const prefix = cookieName(cfg) + "=";
  const value = (cookie || "").split(/;\s*/).find(x => x.startsWith(prefix))?.slice(prefix.length);
  const match = /^(acct_[a-zA-Z0-9]{3,100})\.(\d{10,13})\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(value ?? "");
  if (!match) return null;
  const [, id, exp, nonce, tag] = match;
  const left = Number(exp) - Math.floor(now()/1000);
  return left > 0 && left <= ttl ? { id, body: [id,exp,nonce].join("."), tag } : null;
}
export function sessionMatches(cfg, account, session) {
  return isPartner(account, session.id, cfg) && credentialMode(account) !== null &&
    same(session.tag,hmac(cfg,"session",session.body,currentDigest(account),normalizedEmail(account.email)));
}
