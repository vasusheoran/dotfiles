// The sign-in form is drawn once while signed out: a poll or a return to the page never redraws it,
// so a passphrase the password manager just filled is not wiped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

test("polls while signed out keep the sign-in form the password manager filled", async () => {
  const src = readFileSync(new URL("./page.html", import.meta.url), "utf8").match(/<script>([\s\S]*?)<\/script>/)[1];
  let draws = 0, html = "", ticks = [], onVisible = null;
  const node = () => ({ onsubmit: null, onclick: null, value: "", textContent: "", style: {}, classList: { add() {}, remove() {}, toggle() {} },
    querySelector: () => node(), querySelectorAll: () => [], addEventListener() {}, append() {}, remove() {}, focus() {} });
  const app = { ...node(), querySelector: (q) => (q === "form.login" && !html.includes('class="login"') ? null : node()), get innerHTML() { return html; }, set innerHTML(v) { html = v; draws++; } };
  const document = { hidden: false, activeElement: null, body: node(), getElementById: (id) => (id === "app" ? app : node()),
    querySelector: (s) => (s === "form.login" && html.includes('class="login"') ? node() : html && s === "form" ? node() : null),
    querySelectorAll: () => [], addEventListener: (ev, fn) => { if (ev === "visibilitychange") onVisible = fn; }, createElement: () => node() };
  const ctx = { document, window: {}, navigator: {}, location: { href: "" }, localStorage: { getItem: () => null, setItem() {} },
    fetch: async () => ({ status: 401, ok: false, json: async () => ({}) }), setInterval: (fn) => ticks.push(fn), setTimeout: () => 0,
    clearTimeout() {}, scrollTo() {}, console, URL, JSON, Date, Math, Promise, encodeURIComponent };
  vm.createContext(ctx); vm.runInContext(src, ctx);
  await new Promise((r) => setTimeout(r, 20));
  const first = draws;
  assert.ok(first >= 1 && html.includes('class="login"'), "the sign-in form is drawn");
  for (const t of ticks) t(); onVisible?.();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(draws, first, "no redraw of the sign-in form while signed out");
});
