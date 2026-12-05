// Behaviour tests for the phone page's safety rules (kuchbhi#1422). Run: node --test herdr-app/.config/herdr-app/mods/task-board/web/
// All data here is synthetic.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actArgs, safeFile, hashPass, checkPass, Sessions, originOk, peerOk, clientAddr, safeHref } from "./guard.js";

test("actArgs: Confirm or Change on a card's guesses is task card check, on a card, never the lead (kuchbhi#1546)", () => {
  const upto = "2026-12-05T07:49:15Z";
  assert.deepEqual(actArgs({ action: "check", task: "t1", card: "c12", how: "ok", upto }), ["card", "check", "t1", "c12", "ok", "--upto", upto]);
  assert.deepEqual(actArgs({ action: "check", task: "t1", card: "c12", how: "change", text: "2: no", upto }), ["card", "check", "t1", "c12", "change", "2: no", "--upto", upto]);
  assert.equal(actArgs({ action: "check", task: "t1", card: "c12", how: "ok" }), null, "it names the newest guess the owner saw");
  assert.equal(actArgs({ action: "check", task: "t1", card: "c12", how: "ok", upto: "--x" }), null);
  assert.equal(actArgs({ action: "check", task: "t1", card: "c12", how: "change", upto }), null, "a change needs a reply");
  assert.equal(actArgs({ action: "check", task: "t1", card: "lead", how: "ok", upto }), null);
  assert.equal(actArgs({ action: "check", task: "t1", card: "c12", how: "maybe", upto }), null);
});

test("actArgs answers one question of a gate by its number", () => {
  assert.deepEqual(actArgs({ action: "answer", task: "t1", card: "c2", q: 2, at: "x#1", text: "SSH SELECT" }), ["answer", "t1", "c2", "--q", "2", "--at", "x#1", "SSH SELECT"]);
  assert.equal(actArgs({ action: "answer", task: "t1", card: "c2", q: 2, text: "SSH SELECT" }), null, "a question answer names the gate it was seen on");
  assert.equal(actArgs({ action: "answer", task: "t1", card: "c2", q: "2; rm -rf /", text: "x" }), null, "a question number is a small integer");
  assert.equal(actArgs({ action: "answer", task: "t1", card: "c2", q: 0, text: "x" }), null);
});

test("actArgs builds the task command for each phone action, and nothing else", () => {
  assert.deepEqual(actArgs({ action: "approve", task: "t1", card: "c2", at: "2026-11-30T15:56:17Z#31969", text: "" }), ["approve", "t1", "c2", "--at", "2026-11-30T15:56:17Z#31969"]);
  assert.deepEqual(actArgs({ action: "approve", task: "t1", card: "c2", at: "x#1", text: "OK, swap 3 and 4" }), ["approve", "t1", "c2", "--at", "x#1", "OK, swap 3 and 4"]);
  assert.deepEqual(actArgs({ action: "decline", task: "t1", card: "lead", at: "x#1", text: "not yet" }), ["decline", "t1", "lead", "--at", "x#1", "not yet"]);
  assert.deepEqual(actArgs({ action: "answer", task: "t1", card: "c2", text: "yes" }), ["answer", "t1", "c2", "yes"]);
  assert.deepEqual(actArgs({ action: "send", task: "t1", card: "lead", text: "status?" }), ["send", "t1", "lead", "status?"]);
  assert.deepEqual(actArgs({ action: "new", text: "groom the board", cwd: "/Users/x/workspace/kuchbhi" }), ["new", "--cwd", "/Users/x/workspace/kuchbhi", "groom the board"]);
  assert.deepEqual(actArgs({ action: "new", text: "why is TOTP failing?", cwd: "/Users/x/k", ask: true }), ["new", "--ask", "--cwd", "/Users/x/k", "why is TOTP failing?"]);
});

test("actArgs refuses what the phone must not do: unknown actions, a decline with no reason, a gate without its stamp, odd ids", () => {
  for (const bad of [
    { action: "stop", task: "t1" }, { action: "pause-all" }, { action: "close", task: "t1" },
    { action: "decline", task: "t1", card: "c2", at: "x#1", text: "  " },
    { action: "approve", task: "t1", card: "c2", text: "" },
    { action: "answer", task: "t1", card: "c2", text: "" },
    { action: "send", task: "../etc", card: "c1", text: "x" },
    { action: "send", task: "t1", card: "c1; rm -rf ~", text: "x" },
    { action: "approve", task: "--help", card: "c1", at: "x#1" },
    { action: "new", text: "x", cwd: "relative/path" },
    { action: "send", task: "t1", card: "c2", text: "--dangerously-skip-permissions" },
    { action: "answer", task: "t1", card: "c2", text: "  -h" },
  ]) assert.equal(actArgs(bad), null, JSON.stringify(bad));
});

test("safeFile serves only real files inside the allowed folders", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tb-"))), ok = join(root, "ws"), out = join(root, "secret");
  mkdirSync(join(ok, "reels"), { recursive: true }); mkdirSync(out);
  writeFileSync(join(ok, "reels", "r1.mp4"), "v"); writeFileSync(join(out, "key"), "k");
  symlinkSync(join(out, "key"), join(ok, "link-out")); symlinkSync(join(ok, "reels", "r1.mp4"), join(ok, "link-in"));
  const roots = [ok];
  assert.equal(safeFile(join(ok, "reels", "r1.mp4"), roots), join(ok, "reels", "r1.mp4"));
  assert.equal(safeFile(join(ok, "link-in"), roots), join(ok, "reels", "r1.mp4"), "a link that stays inside is fine");
  assert.equal(safeFile(join(ok, "link-out"), roots), null, "a link out is refused");
  assert.equal(safeFile(join(ok, "..", "secret", "key"), roots), null);
  assert.equal(safeFile(join(out, "key"), roots), null);
  assert.equal(safeFile(join(ok, "reels"), roots), null, "a folder is not a file");
  assert.equal(safeFile(join(ok, "missing.mp4"), roots), null);
  assert.equal(safeFile("reels/r1.mp4", roots), null, "a relative path is refused");
  assert.equal(safeFile(ok + "-evil/x", roots), null, "a sibling folder whose name starts the same is outside");
  mkdirSync(join(ok, ".git")); writeFileSync(join(ok, ".git", "config"), "c"); writeFileSync(join(ok, ".env"), "e");
  assert.equal(safeFile(join(ok, ".env"), roots), null, "hidden files stay hidden");
  assert.equal(safeFile(join(ok, ".git", "config"), roots), null, "so do files in hidden folders");
});

test("a passphrase is kept only as a salted hash and checks in constant form", () => {
  const h = hashPass("correct horse");
  assert.ok(!h.includes("correct horse"));
  assert.equal(checkPass("correct horse", h), true);
  assert.equal(checkPass("wrong", h), false);
  assert.equal(checkPass("correct horse", "garbage"), false);
  assert.notEqual(hashPass("correct horse"), h, "each hash has its own salt");
});

test("sessions are random, expire, can be revoked, and sign-in attempts are limited", () => {
  let now = 1_000_000;
  const s = new Sessions({ ttlMs: 1000, now: () => now, maxTries: 3, windowMs: 60_000 });
  const id = s.create();
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(s.valid(id), true);
  assert.equal(s.valid("nope"), false);
  now += 1001; assert.equal(s.valid(id), false, "expired");
  const id2 = s.create(); s.revokeAll(); assert.equal(s.valid(id2), false, "revoked");
  assert.equal(s.tryLogin("1.2.3.4"), true); s.tryLogin("1.2.3.4"); s.tryLogin("1.2.3.4");
  assert.equal(s.tryLogin("1.2.3.4"), false, "a fourth try in the window is refused");
  now += 60_001; assert.equal(s.tryLogin("1.2.3.4"), true, "the window passes");
  for (let i = 0; i < 50; i++) s.tryLogin("10.0.0." + i);
  now += 60_001; s.tryLogin("1.2.3.4"); assert.ok(s.tries.size <= 2, "old addresses are forgotten");
});

test("an action must come from the page's own address", () => {
  assert.equal(originOk("https://tasks.homelab.codeunbound.dev", "tasks.homelab.codeunbound.dev"), true);
  assert.equal(originOk("https://evil.example", "tasks.homelab.codeunbound.dev"), false);
  assert.equal(originOk(undefined, "tasks.homelab.codeunbound.dev"), false);
  assert.equal(originOk("null", "tasks.homelab.codeunbound.dev"), false);
});

test("only the proxy (and this Mac) may connect", () => {
  const allow = ["192.168.29.155", "127.0.0.1"];
  assert.equal(peerOk("192.168.29.155", allow), true);
  assert.equal(peerOk("::ffff:192.168.29.155", allow), true);
  assert.equal(peerOk("192.168.29.42", allow), false);
  assert.equal(peerOk(undefined, allow), false);
});

test("the sign-in limit counts the address the proxy saw, not one the client wrote", () => {
  assert.equal(clientAddr({ "x-real-ip": "100.64.0.7", "x-forwarded-for": "1.1.1.1, 100.64.0.7" }, "192.168.29.155"), "100.64.0.7");
  assert.equal(clientAddr({ "x-forwarded-for": "1.1.1.1, 100.64.0.7" }, "192.168.29.155"), "100.64.0.7");
  assert.equal(clientAddr({}, "127.0.0.1"), "127.0.0.1");
});

test("a link on the page is only https or a file the board serves", () => {
  assert.equal(safeHref("https://github.com/o/r/pull/1"), "https://github.com/o/r/pull/1");
  assert.equal(safeHref("/Users/x/workspace/a.mp4"), "/file?p=" + encodeURIComponent("/Users/x/workspace/a.mp4"));
  assert.equal(safeHref("~/workspace/a.md"), "/file?p=" + encodeURIComponent("~/workspace/a.md"));
  for (const bad of ["javascript:alert(1)", "JavaScript:x", "data:text/html,x", "http://evil.example", "//evil.example/x", null]) assert.equal(safeHref(bad), null, String(bad));
});
