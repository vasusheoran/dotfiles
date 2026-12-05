// The phone page's safety rules (kuchbhi#1422): which task commands a request may run, which files it may read,
// sign-in, and who may connect. Pure apart from the file checks, so guard.test.js covers each rule.
import { scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, sep } from "node:path";

const TASK = /^[a-z0-9][a-z0-9-]{0,80}$/, CARD = /^(lead|c\d{1,4})$/, AT = /^[^\s]{1,80}$/;
// text starting with "-" would reach hc and claude as a flag, so the phone refuses it
const text = (t) => { const s = typeof t === "string" ? t.trim().slice(0, 4000) : ""; return s.startsWith("-") ? "" : s; };

// the `work task` arguments for one phone action, or null for anything the phone may not do
export function actArgs(b) {
  const a = b?.action, note = text(b?.text);
  // ask: the new-task box starts an ask (kuchbhi#1452); Start lead and Groom start a lead
  if (a === "new") return note && typeof b.cwd === "string" && isAbsolute(b.cwd) && !b.cwd.split("/").includes("..") ? ["new", ...(b.ask === true ? ["--ask"] : []), "--cwd", b.cwd, note] : null;
  if (!TASK.test(b?.task ?? "") || !CARD.test(b?.card ?? "")) return null;
  if (a === "approve" || a === "decline") {
    if (!AT.test(b.at ?? "") || (a === "decline" && !note)) return null;
    return [a, b.task, b.card, "--at", b.at, ...(note ? [note] : [])];
  }
  // a question gate is answered one question at a time, by its number (kuchbhi#1469)
  if (a === "answer" && b.q !== undefined) return note && Number.isInteger(b.q) && b.q >= 1 && b.q <= 4 && AT.test(b.at ?? "") ? [a, b.task, b.card, "--q", String(b.q), "--at", b.at, note] : null;
  if (a === "answer" || a === "send") return note ? [a, b.task, b.card, note] : null;
  // Confirm or Change on a card's guesses (kuchbhi#1546): the answer goes on the card and to the lead
  // upto: the newest guess the page showed, so one the lead added since is not answered unseen
  if (a === "check" && /^c\d{1,4}$/.test(b.card) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(b.upto ?? "")) {
    const upto = ["--upto", b.upto];
    return b.how === "ok" ? ["card", "check", b.task, b.card, "ok", ...upto] : b.how === "change" && note ? ["card", "check", b.task, b.card, "change", note, ...upto] : null;
  }
  return null;
}

// the task and card of a Land or Decline on a card (kuchbhi#1474), or null: never the lead, never a malformed id
export function cardOf(b) {
  return TASK.test(b?.task ?? "") && /^c\d{1,4}$/.test(b?.card ?? "") ? { task: b.task, card: b.card } : null;
}

// the task command that sets the owner's mode (kuchbhi#1518): Available, or Away with an optional UTC end time to the second
export function presenceArgs(b) {
  if (b?.mode === "available") return ["presence", "set", "available"];
  if (b?.mode !== "away") return null;
  if (b.until == null || b.until === "") return ["presence", "set", "away"];
  return typeof b.until === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(b.until) ? ["presence", "set", "away", "--until", b.until] : null;
}

// the real path of a file inside one of the roots, or null: links are followed first, then checked
export function safeFile(p, roots) {
  if (typeof p !== "string" || !isAbsolute(p)) return null;
  let real; try { real = realpathSync(p); if (!statSync(real).isFile()) return null; } catch { return null; }
  if (real.split(sep).some((s) => s === ".git" || s.startsWith(".env"))) return null; // secrets and repo internals stay off the phone
  return roots.some((r) => { let rr; try { rr = realpathSync(r); } catch { return false; } return real.startsWith(rr + sep); }) ? real : null;
}

export function hashPass(pass) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(pass, salt, 32).toString("hex")}`;
}

export function checkPass(pass, stored) {
  const [kind, salt, hash] = String(stored ?? "").split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "hex"), got = scryptSync(String(pass), Buffer.from(salt, "hex"), want.length || 32);
  return want.length === got.length && timingSafeEqual(want, got);
}

// signed-in devices: random ids that expire, all revocable, and a cap on sign-in tries per address
export class Sessions {
  constructor({ ttlMs = 30 * 24 * 3600e3, now = Date.now, maxTries = 5, windowMs = 15 * 60e3 } = {}) {
    Object.assign(this, { ttlMs, now, maxTries, windowMs, ids: new Map(), tries: new Map() });
  }
  create() { const id = randomBytes(32).toString("hex"); this.ids.set(id, this.now() + this.ttlMs); return id; }
  valid(id) { const end = this.ids.get(id); if (!end) return false; if (end < this.now()) { this.ids.delete(id); return false; } return true; }
  revokeAll() { this.ids.clear(); }
  tryLogin(peer) {
    const now = this.now();
    for (const [k, ts] of this.tries) if (ts.every((t) => now - t >= this.windowMs)) this.tries.delete(k);
    const recent = (this.tries.get(peer) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.maxTries) { this.tries.set(peer, recent); return false; }
    this.tries.set(peer, [...recent, now]); return true;
  }
}

// an action must come from the page itself: its Origin names this host
export function originOk(origin, host) {
  try { return !!origin && new URL(origin).host === host; } catch { return false; }
}

// only the proxy (and the allow-list) may connect at all
export function peerOk(addr, allow) {
  return typeof addr === "string" && allow.includes(addr.replace(/^::ffff:/, ""));
}

// the client as NPM saw it: X-Real-IP, else the last X-Forwarded-For entry (earlier ones are whatever the client wrote)
export function clientAddr(headers, peer) {
  const xff = String(headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return String(headers["x-real-ip"] ?? "").trim() || xff.at(-1) || peer;
}

// a link the page may open: https, or a local path served through /file; anything else (javascript:, data:, http:) is dropped
export function safeHref(u) {
  if (typeof u !== "string") return null;
  if (/^https:\/\/[^/]/i.test(u)) return u;
  if (/^~?\/[^/]/.test(u)) return "/file?p=" + encodeURIComponent(u);
  return null;
}
