// The phone page's safety rules (kuchbhi#1422): which task commands a request may run, which files it may read,
// sign-in, and who may connect. Pure apart from the file checks, so guard.test.js covers each rule.
import { scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, sep } from "node:path";

const TASK = /^[a-z0-9][a-z0-9-]{0,80}$/, CARD = /^(lead|c\d{1,4})$/, AT = /^[^\s]{1,80}$/;
const text = (t) => (typeof t === "string" ? t.trim().slice(0, 4000) : "");

// the `work task` arguments for one phone action, or null for anything the phone may not do
export function actArgs(b) {
  const a = b?.action, note = text(b?.text);
  if (a === "new") return note && typeof b.cwd === "string" && isAbsolute(b.cwd) && !b.cwd.split("/").includes("..") ? ["new", "--cwd", b.cwd, note] : null;
  if (!TASK.test(b?.task ?? "") || !CARD.test(b?.card ?? "")) return null;
  if (a === "approve" || a === "decline") {
    if (!AT.test(b.at ?? "") || (a === "decline" && !note)) return null;
    return [a, b.task, b.card, "--at", b.at, ...(note ? [note] : [])];
  }
  if (a === "answer" || a === "send") return note ? [a, b.task, b.card, note] : null;
  return null;
}

// the real path of a file inside one of the roots, or null: links are followed first, then checked
export function safeFile(p, roots) {
  if (typeof p !== "string" || !isAbsolute(p)) return null;
  let real; try { real = realpathSync(p); if (!statSync(real).isFile()) return null; } catch { return null; }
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
    const now = this.now(), recent = (this.tries.get(peer) ?? []).filter((t) => now - t < this.windowMs);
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
