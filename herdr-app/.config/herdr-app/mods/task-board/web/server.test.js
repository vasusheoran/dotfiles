// End-to-end tests for the phone page's server (kuchbhi#1422), against fake `work` and `hc` programs.
// All data here is synthetic.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, realpathSync, rmSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "./server.mjs";
import { hashPass } from "./guard.js";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "tbw-"))), bin = join(dir, "bin"), log = join(dir, "calls.log"), ws = join(dir, "ws");
const TASKS = [{ id: "device-apps", line: "Device apps (o/r#11)", cwd: ws, state: "open", finish: "Epic 12 done",
  lead: { terminal: "t1", session: "s-lead", gate: { kind: "finish", text: "Done when Epic 12 has only owner steps left.", at: "y#2" }, decisions: [] },
  cards: [{ id: "c2", title: "iOS 1.6.1", issue: "o/r#1207", state: "started", terminal: "t2", session: "s-c2",
    gate: { kind: "publish", text: "Submit iOS 1.6.1 to App Review? See https://github.com/o/r/issues/1296 and [x](javascript:alert(1)) and run `gh workflow run ios-release.yml`.", at: "x#1" }, pr: "javascript:alert(1)",
    decisions: [{ kind: "question", text: "Q?", answer: "test flight has 1.6.1", at: "2026-11-30T15:56:03Z" }] },
    { id: "c4", title: "Fuzz step", issue: "o/r#1431", state: "started", terminal: null, session: null,
      gate: { kind: "pr", text: "Land PR #1431 on main? See https://github.com/o/r/pull/1431", at: "x#4" }, decisions: [] },
    { id: "c5", title: "Stuck at a prompt", issue: "o/r#1440", state: "started", terminal: "t5", session: null, decisions: [] },
    { id: "c6", title: "Stage rollup", issue: "o/r#1424", state: "started", terminal: "t6", session: null, pr: "https://github.com/o/r/pull/31", decisions: [] },
    { id: "c7", title: "Workflow lint", issue: "o/r#1442", state: "started", terminal: "t7", session: null, pr: "https://github.com/o/r/pull/32", decisions: [] },
    { id: "c8", title: "Fuzz step", issue: "o/r#1433", state: "started", terminal: "t8", session: null, pr: "https://github.com/o/r/pull/33", decisions: [] },
    { id: "c9", title: "Pricing copy", issue: "o/r#1450", state: "started", terminal: "t8", session: null, pr: "https://github.com/o/r/pull/34", decisions: [] }] },
  { id: "rollout", line: "Rollout (o/r#20)", cwd: ws, state: "open", finish: "", lead: { terminal: "t1", session: null, gate: null, decisions: [] }, cards: [
    { id: "c1", title: "Guard fix", issue: "o/r#21", state: "started", terminal: "t6", session: null, decisions: [], wait: { url: "https://github.com/o/r/actions/runs/501", what: "the prod roll", at: new Date().toISOString() } },
    { id: "c2", title: "Pager rules", issue: "o/r#22", state: "started", terminal: "t7", session: null, decisions: [], wait: { url: "https://github.com/o/r/actions/runs/502", what: "the deploy", at: new Date().toISOString() } }] },
  { id: "why-totp", line: "why is TOTP failing?", kind: "ask", cwd: ws, state: "open", finish: "",
    lead: { terminal: null, session: null, gate: { kind: "answer", text: "Two seeds.\nRecommend: close this.\nDetails:\nVault paths differ", at: "z#1" }, decisions: [] }, cards: [] }];
const H = "a".repeat(40), H3 = "c".repeat(40);
const ASKS = [{ id: "a-9", epic: "o/r#11", title: "Land the hook fix", why_you: "It changes a hook.", ts: "2026-12-01T08:00:00Z", state: "waiting", after_landing: ["roll stage"],
  prs: [{ id: "a-9", repo: "o/r", pr: 7, head: H, key: null, progress: null, reason: null }] }];
let srv, base, host;
const verdict = (d, why = "ok") => JSON.stringify({ hookSpecificOutput: { permissionDecision: d, permissionDecisionReason: `merge-green: ${why}` } });

before(async () => {
  mkdirSync(bin); mkdirSync(join(ws, "reels"), { recursive: true }); writeFileSync(join(ws, "reels", "r1.mp4"), "0123456789");
  writeFileSync(join(ws, "page.html"), "<script>fetch('/api/act')</script>"); writeFileSync(join(ws, "locked.txt"), "x"); chmodSync(join(ws, "locked.txt"), 0);
  const fake = (name, body) => { writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  fake("work", `[ "$1" = pr-customer ] && { [ "$3" = 34 ]; exit $?; }
[ "$1 $2" = "merge-ok check" ] && { [ -f "${join(dir, "record")}" ]; exit $?; }
[ "$1 $2" = "task send" ] && [ -f "${join(dir, "sendfail")}" ] && exit 1
[ "$1 $2 $4" = "task send lead" ] && [ -f "${join(dir, "slowsend")}" ] && sleep 1
[ "$1 $2" = "task ls" ] && [ -f "${join(dir, "slowls")}" ] && sleep 1
[ "$1 $2" = "task ls" ] && [ -f "${join(dir, "lsfail")}" ] && exit 1
case "$1 $2" in "task ls") cat "${join(dir, "tasks.json")}";; "ask open") [ -f "${join(dir, "askdown")}" ] && exit 1; cat "${join(dir, "asks.json")}";; "ask pending") cat "${join(dir, "pending.jsonl")}";; "ask ask") echo a-50;; "ask answer") case "$*" in *"--key a"*) touch "${join(dir, "approved")}";; esac;; esac; exit 0`);
  fake("hc", `case "$1" in ls) [ -f "${join(dir, "leadbusy")}" ] && s=working || s=idle; echo '{"terminals":[{"address":"t1","name":"device-apps-lead","state":"live","status":"'$s'"},{"address":"t2","name":"device-apps-c2","state":"live","status":"working"},{"address":"t5","name":"device-apps-c5","state":"live","status":"blocked"},{"address":"t6","state":"live","status":"idle"},{"address":"t7","state":"live","status":"idle"},{"address":"t8","state":"live","status":"idle"}]}';; read) echo "screen of $2";; esac`);
  fake("gh", `case "$1 $2" in "project item-list") cat "${join(dir, "items.json")}";; "api graphql") cat "${join(dir, "epics.json")}";; "run view") [ ! -f "${join(dir, "rundown")}" ] && [ -f "${join(dir, "runs")}/$3.json" ] && cat "${join(dir, "runs")}/$3.json" || exit 1;; "pr view") [ -f "${join(dir, "ghdown")}" ] && exit 1; n=\${3##*/}; if [ -f "${join(dir, "prs")}/$n.json" ]; then cat "${join(dir, "prs")}/$n.json"; else cat "${join(dir, "pr.json")}"; fi;; "issue view") [ "$3" = 11 ] && printf %s '{"body":"Sort the categories.\\n\\nEnds when #12 is closed."}' || exit 1;; esac`);
  writeFileSync(join(dir, "pending.jsonl"), JSON.stringify({ card: "zakshahq/kuchbhi#12", title: "Which list first?", open: true }) + "\n");
  writeFileSync(join(dir, "asks.json"), JSON.stringify(ASKS));
  writeFileSync(join(dir, "pr.json"), JSON.stringify({ state: "OPEN", headRefOid: H, statusCheckRollup: [{ conclusion: "SUCCESS" }] }));
  const hook = join(dir, "workspace/vasu/homelab/scripts/claude-global"); mkdirSync(hook, { recursive: true });
  writeFileSync(join(hook, "merge-green.sh"), `n=$(sed -n 's/.*pr merge \\([0-9]*\\).*/\\1/p'); echo "hook" >> "${log}"; if [ -f "${dir}/norec-$n.json" ] && [ ! -f "${dir}/record" ]; then cat "${dir}/norec-$n.json"; elif [ -f "${dir}/verdict-$n.json" ] && [ ! -f "${dir}/approved" ]; then cat "${dir}/verdict-$n.json"; else cat "${join(dir, "verdict.json")}"; fi\n`);
  mkdirSync(join(dir, "prs")); mkdirSync(join(dir, "handoffs", "tasks"), { recursive: true }); mkdirSync(join(dir, "runs"));
  writeFileSync(join(dir, "runs", "501.json"), JSON.stringify({ status: "in_progress", conclusion: "" }));
  writeFileSync(join(dir, "runs", "502.json"), JSON.stringify({ status: "completed", conclusion: "success" }));
  writeFileSync(join(dir, "prs", "31.json"), JSON.stringify({ state: "OPEN", headRefOid: H3, statusCheckRollup: [{ conclusion: "SUCCESS" }, { conclusion: "", status: "IN_PROGRESS" }, { state: "PENDING" }] }));
  writeFileSync(join(dir, "prs", "32.json"), JSON.stringify({ state: "OPEN", headRefOid: H3, statusCheckRollup: [{ conclusion: "SUCCESS" }] }));
  writeFileSync(join(dir, "prs", "33.json"), JSON.stringify({ state: "OPEN", headRefOid: H3, statusCheckRollup: [{ conclusion: "SUCCESS" }] }));
  writeFileSync(join(dir, "verdict-32.json"), verdict("deny", "refused: PR #32 touches protected or customer-facing files; only the owner lands it. Put a merge ask on the screen"));
  writeFileSync(join(dir, "prs", "34.json"), JSON.stringify({ state: "OPEN", headRefOid: H3, statusCheckRollup: [] }));
  writeFileSync(join(dir, "verdict-34.json"), verdict("deny", "refused: PR #34 touches protected or customer-facing files; only the owner lands it. Put a merge ask on the screen"));
  writeFileSync(join(dir, "verdict-33.json"), verdict("deny", "refused: no merge-ok record for PR #33"));
  writeFileSync(join(dir, "verdict.json"), verdict("allow"));
  writeFileSync(join(dir, "tasks.json"), JSON.stringify(TASKS));
  const item = (number, title, status, priority = "P2") => ({ status, priority, content: { number, title, repository: "zakshahq/kuchbhi", url: `https://github.com/zakshahq/kuchbhi/issues/${number}` } });
  writeFileSync(join(dir, "items.json"), JSON.stringify({ items: [item(11, "Epic 11: Filtering", "Ready"), item(12, "Card under 11", "Ready"), item(13, "Epic 13: Old", "Ready")] }));
  const epic = (number, title, subs) => ({ number, title, subIssues: { nodes: subs.map(([n, state]) => ({ number: n, state, repository: { nameWithOwner: "zakshahq/kuchbhi" } })) } });
  writeFileSync(join(dir, "epics.json"), JSON.stringify({ data: { search: { nodes: [epic(11, "Epic 11: Filtering", [[12, "OPEN"]]), epic(13, "Epic 13: Old", [[14, "CLOSED"]])] } } }));
  writeFileSync(join(dir, "pass.hash"), hashPass("open sesame"));
  srv = await start({ host: "127.0.0.1", port: 0, allow: ["127.0.0.1"], passFile: join(dir, "pass.hash"), roots: [ws], path: `${bin}:/usr/bin:/bin`, home: dir });
  base = `http://127.0.0.1:${srv.address().port}`; host = `127.0.0.1:${srv.address().port}`;
});
after(() => srv.close());

const post = (p, body, h = {}) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json", origin: `http://${host}`, ...h }, body: JSON.stringify(body) });
let cookieJar; // one sign-in for all tests: the server allows 5 tries per 15 minutes
const login = async () => (cookieJar ??= (await post("/api/login", { pass: "open sesame" })).headers.get("set-cookie").split(";")[0]);

test("the page loads without sign-in, but no data does", async () => {
  assert.equal((await fetch(base + "/")).status, 200);
  assert.equal((await fetch(base + "/api/state")).status, 401);
  assert.equal((await post("/api/act", { action: "send", task: "device-apps", card: "c2", text: "hi" })).status, 401);
});

test("a wrong passphrase gets no session; the right one gets a cookie that is HttpOnly and SameSite=Strict", async () => {
  assert.equal((await post("/api/login", { pass: "nope" })).status, 403);
  const r = await post("/api/login", { pass: "open sesame" }), c = r.headers.get("set-cookie");
  assert.equal(r.status, 200); assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Strict/);
});

test("the state gives the phone what it shows: waiting cards with their question, links, commands, last answer and Herdr name", async () => {
  const s = await (await fetch(base + "/api/state", { headers: { cookie: await login() } })).json();
  const t = s.tasks[0], c = t.needs.find((x) => x.id === "c2"), goal = t.needs.find((x) => x.id === "lead");
  assert.equal(t.id, "device-apps"); assert.equal(t.lead.name, "device-apps-lead");
  assert.equal(c.id, "c2"); assert.equal(c.name, "device-apps-c2"); assert.equal(c.gate.headline, "Submit iOS 1.6.1 to App Review?");
  assert.deepEqual(c.gate.links.map((l) => l.label), ["o/r#1296"]);
  assert.deepEqual(c.gate.commands, ["gh workflow run ios-release.yml"]);
  assert.equal(c.lastAnswer, "You answered: test flight has 1.6.1");
  assert.deepEqual([goal.gate.kind, goal.gate.at, goal.gate.headline], ["finish", "y#2", "Done when Epic 12 has only owner steps left."], "the lead's goal waits with the cards");
});

test("an action runs the task command with exactly the phone's arguments, and only from the page's own origin", async () => {
  const cookie = await login();
  writeFileSync(log, "");
  assert.equal((await post("/api/act", { action: "approve", task: "device-apps", card: "c2", at: "x#1", text: "OK" }, { cookie })).status, 200);
  assert.match(readFileSync(log, "utf8"), /^work task approve device-apps c2 --at x#1 OK$/m);
  assert.equal((await post("/api/act", { action: "stop", task: "device-apps" }, { cookie })).status, 400);
  assert.equal((await post("/api/act", { action: "send", task: "device-apps", card: "c2", text: "x" }, { cookie, origin: "https://evil.example" })).status, 403);
});

test("a session's screen and a linked file are served only when they belong to an open task or the workspace", async () => {
  const cookie = await login();
  assert.equal(await (await fetch(base + "/api/screen?t=t2", { headers: { cookie } })).text(), "screen of t2\n");
  assert.equal((await fetch(base + "/api/screen?t=t9", { headers: { cookie } })).status, 404);
  const f = await fetch(base + "/file?p=" + encodeURIComponent(join(ws, "reels", "r1.mp4")), { headers: { cookie, range: "bytes=2-5" } });
  assert.equal(f.status, 206); assert.equal(await f.text(), "2345"); assert.equal(f.headers.get("content-type"), "video/mp4");
  assert.equal((await fetch(base + "/file?p=" + encodeURIComponent("/etc/hosts"), { headers: { cookie } })).status, 404);
  assert.equal((await fetch(base + "/file?p=" + encodeURIComponent("~/ws/reels/r1.mp4"), { headers: { cookie } })).status, 200, "a gate may name a file from the home folder with ~");
});

test("Next lists what can be led, with a ready-made task line, and the epics with nothing left to lead", async () => {
  const n = await (await fetch(base + "/api/next", { headers: { cookie: await login() } })).json();
  assert.deepEqual(n.items.map((x) => x.line), ["Epic 11: Filtering (zakshahq/kuchbhi#11)"]);
  assert.equal(n.items[0].counts, "1 ready");
  assert.deepEqual(n.stuck.map((x) => [x.number, x.why]), [[13, "all 1 cards closed"]]);
  assert.equal((await fetch(base + "/api/next")).status, 401);
});

test("a byte range longer than the file, or a file it cannot read, gets an answer and the server keeps running", async () => {
  const cookie = await login(), f = (p, h = {}) => fetch(base + "/file?p=" + encodeURIComponent(join(ws, p)), { headers: { cookie, ...h } });
  const r = await f("reels/r1.mp4", { range: "bytes=-99" });
  assert.equal(r.status, 206); assert.equal(await r.text(), "0123456789");
  await f("locked.txt").then((x) => x.text()).catch(() => null);
  assert.equal((await fetch(base + "/api/state", { headers: { cookie } })).status, 200, "still up");
});

test("an HTML page from the workspace opens sandboxed, so its script cannot act as the board", async () => {
  const r = await fetch(base + "/file?p=" + encodeURIComponent(join(ws, "page.html")), { headers: { cookie: await login() } });
  assert.match(r.headers.get("content-security-policy") ?? "", /sandbox/);
});

test("links the state hands the page are safe to open, and a new task starts only where an open task runs", async () => {
  const cookie = await login();
  const s = await (await fetch(base + "/api/state", { headers: { cookie } })).json();
  for (const t of s.tasks) for (const c of [...t.needs, ...t.working, ...t.rest]) {
    for (const l of c.gate?.links ?? []) assert.match(l.href, /^(https:|\/file\?p=)/);
    if (c.pr) assert.match(c.pr, /^https:/);
  }
  assert.equal((await post("/api/act", { action: "new", text: "x", cwd: "/" }, { cookie })).status, 400);
  assert.equal((await post("/api/act", { action: "new", text: "x", cwd: ws }, { cookie })).status, 200);
});

test("the session cookie is always Secure, and the Origin is checked against Host only", async () => {
  const r = await post("/api/login", { pass: "open sesame" }, { "x-real-ip": "10.9.9.9" });
  assert.match(r.headers.get("set-cookie"), /Secure/);
  const cookie = await login();
  assert.equal((await post("/api/act", { action: "send", task: "device-apps", card: "c2", text: "x" }, { cookie, origin: "https://evil.example", "x-forwarded-host": "evil.example" })).status, 403);
});

test("the server runs its command when started through a symlink, as launchd does via ~/.config", async () => {
  const link = join(dir, "linked"); (await import("node:fs")).symlinkSync(new URL(".", import.meta.url).pathname, link);
  const home = join(dir, "home"); mkdirSync(home);
  const code = await new Promise((res) => { const p = spawn(process.execPath, [join(link, "server.mjs"), "set-pass"], { env: { ...process.env, HOME: home } });
    p.stdin.end("a long enough passphrase\n"); p.on("exit", res); });
  assert.equal(code, 0);
  assert.match(readFileSync(join(home, ".config", "task-board-web", "pass.hash"), "utf8"), /^scrypt\$/);
});

// Ready to land on the phone (kuchbhi#1435)
test("the state lists the owner's landing asks with each PR's status; a card whose gate lands a PR is in its own task's Needs you", async () => {
  const s = await (await fetch(base + "/api/state", { headers: { cookie: await login() } })).json();
  assert.deepEqual(s.land.asks.map((a) => [a.id, a.title, a.landable, a.prs.map((p) => `${p.ref} ${p.status}`)]), [["a-9", "Land the hook fix", true, ["o/r#7 ready"]]]);
  assert.deepEqual(s.land.asks[0].after, ["roll stage"]);
  assert.equal(s.land.gates, undefined, "no list of every task's landing gates");
  assert.ok(s.tasks.find((t) => t.id === "device-apps").needs.some((c) => c.id === "c4" && c.kind === "land"));
});

// Land answers at once (a batch can outlast the proxy's timeout) and the state reports how it ended
const landed = async (cookie) => {
  for (let i = 0; i < 100; i++) {
    const s = await (await fetch(base + "/api/state", { headers: { cookie } })).json();
    if (!s.land.running && s.land.last) return s.land.last;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Land did not finish");
};

test("Land records the owner's answer, asks the landing hook, lands the PR and records it", async () => {
  const cookie = await login(); writeFileSync(log, "");
  const r = await post("/api/land", { id: "a-9", action: "land" }, { cookie });
  assert.equal(r.status, 202);
  const last = await landed(cookie);
  assert.deepEqual([last.id, last.ok, last.msg], ["a-9", true, "landed. Next: roll stage"]);
  const calls = readFileSync(log, "utf8");
  assert.match(calls, /^work ask answer a-9 --key a --by owner --via screen --note /m);
  assert.match(calls, /^hook$/m);
  assert.match(calls, new RegExp(`^gh pr merge 7 --squash --match-head-commit ${H} -R o/r --delete-branch$`, "m"));
  assert.match(calls, /^work ask progress a-9 --pr o\/r#7 --state landed$/m);
});

test("a hook refusal comes back to the phone with its reason, and gh never lands the PR", async () => {
  const cookie = await login(); writeFileSync(log, ""); writeFileSync(join(dir, "verdict.json"), verdict("deny", "checks are red"));
  try {
    assert.equal((await post("/api/land", { id: "a-9", action: "land" }, { cookie })).status, 202);
    const last = await landed(cookie);
    assert.deepEqual([last.ok, last.msg], [false, "o/r#7 not landed: checks are red"]);
    assert.doesNotMatch(readFileSync(log, "utf8"), /gh pr merge/);
  } finally { writeFileSync(join(dir, "verdict.json"), verdict("allow")); }
});

test("Land refuses an ask that is not ready on GitHub now, or that does not exist, and runs nothing", async () => {
  const cookie = await login(); writeFileSync(log, "");
  writeFileSync(join(dir, "pr.json"), JSON.stringify({ state: "OPEN", headRefOid: H, statusCheckRollup: [{ conclusion: "FAILURE" }] }));
  try {
    const r = await post("/api/land", { id: "a-9", action: "land" }, { cookie });
    assert.equal(r.status, 409); assert.match((await r.json()).error, /checks did not pass/);
  } finally { writeFileSync(join(dir, "pr.json"), JSON.stringify({ state: "OPEN", headRefOid: H, statusCheckRollup: [{ conclusion: "SUCCESS" }] })); }
  assert.equal((await post("/api/land", { id: "a-nope", action: "land" }, { cookie })).status, 404);
  assert.doesNotMatch(readFileSync(log, "utf8"), /ask answer|ask progress|hook|pr merge/);
});

test("Decline needs a reason and records Hold with it; Land needs a session and the page's own origin", async () => {
  const cookie = await login(); writeFileSync(log, "");
  assert.equal((await post("/api/land", { id: "a-9", action: "decline", text: "  " }, { cookie })).status, 400);
  assert.equal((await post("/api/land", { id: "a-9", action: "decline", text: "too risky today" }, { cookie })).status, 200);
  assert.match(readFileSync(log, "utf8"), /^work ask answer a-9 --key b --by owner --via screen --note too risky today$/m);
  assert.equal((await post("/api/land", { id: "a-9", action: "land" })).status, 401);
  assert.equal((await post("/api/land", { id: "a-9", action: "land" }, { cookie, origin: "https://evil.example" })).status, 403);
});

test("Decline holds only an ask still waiting for the owner, and a body that is not JSON gets a 400", async () => {
  const cookie = await login(); writeFileSync(log, "");
  writeFileSync(join(dir, "asks.json"), JSON.stringify([{ ...ASKS[0], state: "approved", prs: [{ ...ASKS[0].prs[0], key: "a", by: "owner" }] }]));
  try {
    const r = await post("/api/land", { id: "a-9", action: "decline", text: "too late" }, { cookie });
    assert.equal(r.status, 409); assert.match((await r.json()).error, /already answered/);
  } finally { writeFileSync(join(dir, "asks.json"), JSON.stringify(ASKS)); }
  assert.doesNotMatch(readFileSync(log, "utf8"), /ask answer/);
  const bad = await fetch(base + "/api/land", { method: "POST", headers: { "content-type": "application/json", origin: `http://${host}`, cookie }, body: "{not json" });
  assert.equal(bad.status, 400);
});

// Next lead overview on the phone (kuchbhi#1444)
test("the overview of a Next item gives its cards by status, what waits on the owner, the goal and the finish line", async () => {
  const cookie = await login();
  const r = await fetch(base + "/api/overview?key=" + encodeURIComponent("zakshahq/kuchbhi#11"), { headers: { cookie } }), o = await r.json();
  assert.equal(r.status, 200);
  assert.deepEqual([o.title, o.epic, o.line], ["Epic 11: Filtering", true, "Epic 11: Filtering (zakshahq/kuchbhi#11)"]);
  assert.deepEqual(o.groups, [], "the card with an open ask shows only under Waiting on you");
  assert.deepEqual(o.waiting.map((w) => [w.number, w.title]), [[12, "Which list first?"]]);
  assert.equal(o.nothing, null); assert.match(o.url, /^https:\/\/github\.com\//);
  assert.deepEqual([o.goal, o.finish, o.bodyError], ["Sort the categories.", "Ends when #12 is closed.", false]);
});

test("when the body does not load the cards still show; an unknown or malformed key, or no session, is refused", async () => {
  const cookie = await login();
  const o = await (await fetch(base + "/api/overview?key=" + encodeURIComponent("zakshahq/kuchbhi#13"), { headers: { cookie } })).json();
  assert.deepEqual([o.title, o.goal, o.bodyError, o.nothing], ["Epic 13: Old", null, true, "all 1 cards closed"]);
  assert.equal((await fetch(base + "/api/overview?key=" + encodeURIComponent("zakshahq/kuchbhi#99"), { headers: { cookie } })).status, 404);
  assert.equal((await fetch(base + "/api/overview?key=" + encodeURIComponent("-x; rm#1"), { headers: { cookie } })).status, 400);
  assert.equal((await fetch(base + "/api/overview?key=" + encodeURIComponent("zakshahq/kuchbhi#11"))).status, 401);
});

// Needs you says what kind of ask each card is (kuchbhi#1451)
test("each Needs-you card carries its kind, and a task lists the landing asks for its epic", async () => {
  const s = await (await fetch(base + "/api/state", { headers: { cookie: await login() } })).json(), t = s.tasks[0];
  assert.deepEqual(t.needs.map((c) => [c.id, c.kind]).sort(), [["c2", "approve"], ["c4", "land"], ["c5", "command"], ["c7", "land"], ["lead", "approve"]]);
  assert.deepEqual(t.lands, ["a-9"]);
  assert.equal(s.land.asks[0].epic, "o/r#11");
});

// Ask (kuchbhi#1452)
test("an ask shows as a task of kind ask whose answer card carries the answer, the recommendation and the details", async () => {
  const s = await (await fetch(base + "/api/state", { headers: { cookie: await login() } })).json(), t = s.tasks.find((x) => x.id === "why-totp");
  assert.equal(t.kind, "ask"); assert.equal(s.tasks[0].kind, "lead");
  const [c] = t.needs;
  assert.deepEqual([c.title, c.kind, c.gate.parts], ["why is TOTP failing?", "answer", { answer: "Two seeds.", recommend: "close this.", details: "Vault paths differ" }]);
});

test("the server runs `work ask tick` on a timer, so an answer a busy lead refused is sent again", async () => {
  const s = await start({ host: "127.0.0.1", port: 0, allow: ["127.0.0.1"], passFile: join(dir, "pass.hash"), roots: [ws], path: `${bin}:/usr/bin:/bin`, home: dir, tickMs: 50 });
  await new Promise((r) => setTimeout(r, 300)); s.close();
  assert.match(readFileSync(log, "utf8"), /^work ask tick$/m);
});

// kuchbhi#1474: no In review; the server keeps one clock next to the task files and wakes the lead
const clockFile = () => join(dir, "handoffs", "tasks", ".waiting.json");
const readClock = () => JSON.parse(readFileSync(clockFile(), "utf8"));
const sends = () => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("work task send device-apps lead "));

test("no card is In review: CI running stays in Working with its line, a PR only the owner may land is a Land card in Needs you", async () => {
  const s = await (await fetch(base + "/api/state", { headers: { cookie: await login() } })).json(), t = s.tasks[0];
  const all = [...t.needs, ...t.working, ...t.rest];
  assert.ok(all.every((c) => c.col !== "review"));
  const c6 = t.working.find((c) => c.id === "c6"), c7 = t.needs.find((c) => c.id === "c7"), c8 = t.working.find((c) => c.id === "c8");
  assert.deepEqual([c6.col, c6.line], ["ci", "CI running · 1 of 3 checks done"]);
  assert.deepEqual([c7.col, c7.kind], ["land", "land"]); assert.match(c7.line, /^Only you may land it: /);
  assert.equal(c8.col, "lead"); assert.match(c8.line, /^Waiting on the lead to land, /);
  const c9 = t.working.find((c) => c.id === "c9");
  assert.deepEqual([c9.col, c9.line], ["lead", "Needs a preview link: the lead raises the landing ask"], "a customer-facing PR is the lead's to ask, with a preview link");
});

test("a card waiting on the lead wakes it once; the clock file keeps since and told, and a restarted server tells nobody again", async () => {
  rmSync(clockFile(), { force: true }); rmSync(join(dir, "approved"), { force: true }); writeFileSync(log, "");
  const again = () => start({ host: "127.0.0.1", port: 0, allow: ["127.0.0.1"], passFile: join(dir, "pass.hash"), roots: [ws], path: `${bin}:/usr/bin:/bin`, home: dir, tickMs: 600_000, watchMs: 600_000 });
  const s1 = await again();
  try {
    await s1.watch();
    assert.deepEqual(sends(), ["work task send device-apps lead Owner: Available. Board: c8 (Fuzz step): its PR is green and yours to land. Land it. c9 (Pricing copy): its PR is customer-facing. Raise its landing ask with a preview link."]);
    await s1.watch();
  } finally { s1.close(); }
  const c = readClock().clock["device-apps/c8"];
  assert.equal(c.why, "green"); assert.ok(c.since); assert.equal(c.told, c.since);
  assert.equal(readClock().clock["device-apps/c7"], undefined, "an owner-only PR waits on the owner, not the lead");
  assert.equal(sends().length, 1, "told once");
  const s2 = await again();
  try { await s2.watch(); } finally { s2.close(); }
  assert.equal(sends().length, 1, "a restart keeps the clock");
  assert.deepEqual(readClock().clock["device-apps/c8"], c);
});

test("after 30 minutes on the clock the card is Stuck in Needs you, read back from the clock file after a restart", async () => {
  const f = readClock(), old = new Date(Date.now() - 31 * 60_000).toISOString();
  f.clock["device-apps/c8"] = { ...f.clock["device-apps/c8"], since: old, told: old };
  writeFileSync(clockFile(), JSON.stringify(f));
  const s2 = await start({ host: "127.0.0.1", port: 0, allow: ["127.0.0.1"], passFile: join(dir, "pass.hash"), roots: [ws], path: `${bin}:/usr/bin:/bin`, home: dir, tickMs: 600_000, watchMs: 600_000 });
  try {
    const b = `http://127.0.0.1:${s2.address().port}`, h = { "content-type": "application/json", origin: `http://127.0.0.1:${s2.address().port}` };
    const cookie = (await fetch(b + "/api/login", { method: "POST", headers: h, body: JSON.stringify({ pass: "open sesame" }) })).headers.get("set-cookie").split(";")[0];
    const s = await (await fetch(b + "/api/state", { headers: { cookie } })).json(), c8 = s.tasks[0].needs.find((c) => c.id === "c8");
    assert.deepEqual([c8.col, c8.kind], ["stuck", "stuck"]); assert.match(c8.line, /^The lead was told 31 min ago/);
  } finally { s2.close(); }
});

test("Land on a card raises the landing ask, records the owner's Merge and lands the PR through the hook", async () => {
  const cookie = await login(); writeFileSync(log, "");
  try {
    assert.equal((await post("/api/land", { task: "device-apps", card: "c8", action: "land" }, { cookie })).status, 409, "the lead lands this one");
    const r = await post("/api/land", { task: "device-apps", card: "c7", action: "land" }, { cookie });
    assert.equal(r.status, 202);
    const last = await landed(cookie);
    assert.equal(last.ok, true, last.msg);
    const calls = readFileSync(log, "utf8");
    assert.match(calls, new RegExp(`^work ask ask o/r#1442 .*--kind merge .*--pr o/r#32 --head ${H3} .*--batch-key merge:o/r#11`, "m"));
    assert.match(calls, /^work ask answer a-50 --key a --by owner --via screen/m);
    assert.match(calls, new RegExp(`^gh pr merge 32 --squash --match-head-commit ${H3} -R o/r --delete-branch$`, "m"));
  } finally { rmSync(join(dir, "approved"), { force: true }); }
});

test("Decline on a Land card needs a reason, holds it and tells the card; a bad card id is refused", async () => {
  const cookie = await login(); writeFileSync(log, "");
  assert.equal((await post("/api/land", { task: "device-apps", card: "c7", action: "decline", text: " " }, { cookie })).status, 400);
  assert.equal((await post("/api/land", { task: "device-apps", card: "c7", action: "decline", text: "not before the release" }, { cookie })).status, 200);
  const calls = readFileSync(log, "utf8");
  assert.match(calls, /^work ask answer a-50 --key b --by owner --via screen --note not before the release$/m);
  assert.match(calls, /^work task send device-apps c7 The owner held PR o\/r#32: not before the release$/m);
  assert.doesNotMatch(calls, /pr merge/);
  assert.equal((await post("/api/land", { task: "../x", card: "c7", action: "land" }, { cookie })).status, 400);
});

const fresh = async () => {
  const s2 = await start({ host: "127.0.0.1", port: 0, allow: ["127.0.0.1"], passFile: join(dir, "pass.hash"), roots: [ws], path: `${bin}:/usr/bin:/bin`, home: dir, tickMs: 600_000, watchMs: 600_000 });
  const b = `http://127.0.0.1:${s2.address().port}`, h = { "content-type": "application/json", origin: `http://127.0.0.1:${s2.address().port}` };
  const cookie = (await fetch(b + "/api/login", { method: "POST", headers: h, body: JSON.stringify({ pass: "open sesame" }) })).headers.get("set-cookie").split(";")[0];
  try { return await (await fetch(b + "/api/state", { headers: { cookie } })).json(); } finally { s2.close(); }
};

test("a declined card leaves Needs you: it waits on the card in Working, the decline survives a restart, and a new head brings Land back", async () => {
  const s = await (await fetch(base + "/api/state", { headers: { cookie: await login() } })).json(), c7 = s.tasks[0].working.find((c) => c.id === "c7");
  assert.deepEqual([c7.col, c7.line], ["lead", "Declined: not before the release, waiting on the card"]);
  assert.ok(!s.tasks[0].needs.some((c) => c.id === "c7"));
  const d = readClock().declined?.["device-apps/c7"] ?? readClock().adds?.["device-apps/c7"]; // a save takes adds into declined
  assert.deepEqual([d.pr, d.head, d.reason], ["https://github.com/o/r/pull/32", H3, "not before the release"]); assert.ok(d.at);
  assert.equal((await fresh()).tasks[0].working.find((c) => c.id === "c7").line, "Declined: not before the release, waiting on the card", "after a restart");
  const H4 = "e".repeat(40);
  writeFileSync(join(dir, "prs", "32.json"), JSON.stringify({ state: "OPEN", headRefOid: H4, statusCheckRollup: [{ conclusion: "SUCCESS" }] }));
  try {
    const n = (await fresh()).tasks[0].needs.find((c) => c.id === "c7");
    assert.deepEqual([n.col, n.kind], ["land", "land"], "the card pushed a fix");
    assert.equal(readClock().declined["device-apps/c7"], undefined);
  } finally { writeFileSync(join(dir, "prs", "32.json"), JSON.stringify({ state: "OPEN", headRefOid: H3, statusCheckRollup: [{ conclusion: "SUCCESS" }] })); }
});

// review fixes: a pass at a time, GitHub down at start, wakes that fail, a card done while the server was down, the desk's declines
const quiet = () => start({ host: "127.0.0.1", port: 0, allow: ["127.0.0.1"], passFile: join(dir, "pass.hash"), roots: [ws], path: `${bin}:/usr/bin:/bin`, home: dir, tickMs: 600_000, watchMs: 600_000 });

test("a pass asked for while one runs is the same pass, not another one piled on", async () => {
  const s1 = await quiet();
  try { const a = s1.watch(), b = s1.watch(); assert.equal(a, b); await a; } finally { s1.close(); }
});

test("GitHub unreadable at start: the server keeps what the clock file says and wakes nobody", async () => {
  const before = readClock(); writeFileSync(join(dir, "ghdown"), ""); writeFileSync(log, "");
  const s1 = await quiet();
  try {
    await s1.watch();
    assert.deepEqual(sends(), []);
    assert.deepEqual(readClock().clock["device-apps/c8"], before.clock["device-apps/c8"]);
    assert.equal(readClock().prs["https://github.com/o/r/pull/33"].checks, "green", "the last facts stay");
  } finally { s1.close(); rmSync(join(dir, "ghdown"), { force: true }); }
});

test("a card that turned done while the server was down is told done once", async () => {
  const f = readClock(); f.cols = { ...f.cols, "device-apps/c8": "lead" }; writeFileSync(clockFile(), JSON.stringify(f)); writeFileSync(log, "");
  writeFileSync(join(dir, "prs", "33.json"), JSON.stringify({ state: "MERGED", headRefOid: H3, statusCheckRollup: [] }));
  const s1 = await quiet();
  try {
    await s1.watch(); await s1.watch();
    assert.equal(sends().filter((l) => l.includes("c8 (Fuzz step) is done.")).length, 1);
  } finally { s1.close(); writeFileSync(join(dir, "prs", "33.json"), JSON.stringify({ state: "OPEN", headRefOid: H3, statusCheckRollup: [{ conclusion: "SUCCESS" }] })); }
});

test("a wake that does not reach the lead is not sent again on the next pass, but after its backoff", async () => {
  rmSync(clockFile(), { force: true }); writeFileSync(join(dir, "sendfail"), ""); writeFileSync(log, "");
  const s1 = await quiet();
  try {
    await s1.watch(); await s1.watch(); await s1.watch();
    assert.equal(sends().length, 1, "one try, then wait 30 seconds");
    assert.equal(readClock().clock["device-apps/c8"].told, null);
  } finally { s1.close(); rmSync(join(dir, "sendfail"), { force: true }); }
});

test("a Decline the desk added to the clock file is taken in by the server, and the file's lock is left free", async () => {
  const s1 = await quiet();
  try {
    await s1.watch();
    const f = readClock(), d = { pr: "https://github.com/o/r/pull/32", head: H3, reason: "from the desk", at: new Date().toISOString() };
    f.adds = { "device-apps/c7": d }; writeFileSync(clockFile(), JSON.stringify(f));
    await s1.watch();
    const after = readClock();
    assert.deepEqual([after.declined["device-apps/c7"], after.adds ?? {}], [d, {}]);
    assert.equal(existsSync(`${clockFile()}.lock`), false);
  } finally { s1.close(); }
});

test("Land and Decline on one card never run at once, and a long reason is cut at 4000 characters", async () => {
  const clear = () => { const f = readClock(); delete f.declined?.["device-apps/c7"]; delete f.adds?.["device-apps/c7"]; writeFileSync(clockFile(), JSON.stringify(f)); };
  const on = async (fn) => {
    const s1 = await quiet(), b = `http://127.0.0.1:${s1.address().port}`, h = { "content-type": "application/json", origin: `http://127.0.0.1:${s1.address().port}` };
    try {
      const ck = (await fetch(b + "/api/login", { method: "POST", headers: h, body: JSON.stringify({ pass: "open sesame" }) })).headers.get("set-cookie").split(";")[0];
      await fn((body) => fetch(b + "/api/land", { method: "POST", headers: { ...h, cookie: ck }, body: JSON.stringify(body) }));
    } finally { s1.close(); rmSync(join(dir, "approved"), { force: true }); }
  };
  clear(); writeFileSync(log, "");
  await on(async (go) => {
    assert.equal((await go({ task: "device-apps", card: "c7", action: "decline", text: "x".repeat(5000) })).status, 200);
    const note = readFileSync(log, "utf8").split("\n").find((l) => l.startsWith("work ask answer a-50 --key b"));
    assert.equal(note.split("--note ")[1].length, 4000);
  });
  clear();
  await on(async (go) => {
    const r = await Promise.all([go({ task: "device-apps", card: "c7", action: "decline", text: "wait" }), go({ task: "device-apps", card: "c7", action: "land" })]);
    assert.equal(r.filter((x) => x.status === 409).length, 1, r.map((x) => x.status).join(" "));
  });
});

// re-review fixes: a Decline during a pass, the heartbeat, the lock
test("a phone Decline that lands while a pass runs is kept", async () => {
  rmSync(clockFile(), { force: true }); writeFileSync(join(dir, "leadbusy"), ""); writeFileSync(join(dir, "slowsend"), "");
  const s1 = await quiet(), b = `http://127.0.0.1:${s1.address().port}`, h = { "content-type": "application/json", origin: `http://127.0.0.1:${s1.address().port}` };
  try {
    await s1.watch();
    rmSync(join(dir, "leadbusy"));
    const p = s1.watch(); // wakes the lead, slowly
    await new Promise((r) => setTimeout(r, 300));
    const ck = (await fetch(b + "/api/login", { method: "POST", headers: h, body: JSON.stringify({ pass: "open sesame" }) })).headers.get("set-cookie").split(";")[0];
    const r = await fetch(b + "/api/land", { method: "POST", headers: { ...h, cookie: ck }, body: JSON.stringify({ task: "device-apps", card: "c7", action: "decline", text: "mid pass" }) });
    assert.equal(r.status, 200);
    await p; await s1.watch();
    assert.equal(readClock().declined["device-apps/c7"]?.reason, "mid pass");
  } finally { s1.close(); rmSync(join(dir, "slowsend"), { force: true }); rmSync(join(dir, "leadbusy"), { force: true }); }
});

test("a pass writes the clock file's time when it starts, so a long pass never looks like a stopped server", async () => {
  const f = readClock(); f.at = "2000-01-01T00:00:00.000Z"; writeFileSync(clockFile(), JSON.stringify(f)); writeFileSync(join(dir, "slowls"), "");
  const s1 = await quiet();
  try {
    await new Promise((r) => setTimeout(r, 400));
    assert.ok(readClock().at > "2000-01-01T00:00:00.000Z", readClock().at);
    await s1.watch();
  } finally { s1.close(); rmSync(join(dir, "slowls"), { force: true }); }
});

test("a held lock is waited for, not taken, until it is 10 seconds old", async () => {
  rmSync(clockFile(), { force: true }); mkdirSync(`${clockFile()}.lock`);
  const s1 = await quiet();
  try {
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(existsSync(clockFile()), false, "nothing written under someone else's lock");
    rmSync(`${clockFile()}.lock`, { recursive: true });
    await s1.watch();
    assert.equal(existsSync(clockFile()), true);
  } finally { s1.close(); rmSync(`${clockFile()}.lock`, { recursive: true, force: true }); }
});

test("a long pass keeps writing the clock file's time on a timer, not only when it starts", async () => {
  writeFileSync(join(dir, "slowls"), "");
  const s1 = await start({ host: "127.0.0.1", port: 0, allow: ["127.0.0.1"], passFile: join(dir, "pass.hash"), roots: [ws], path: `${bin}:/usr/bin:/bin`, home: dir, tickMs: 600_000, watchMs: 600_000, beatMs: 200 });
  try {
    await new Promise((r) => setTimeout(r, 300)); const a1 = readClock().at;
    await new Promise((r) => setTimeout(r, 450)); const a2 = readClock().at;
    assert.ok(a2 > a1, `${a1} then ${a2}`);
    await s1.watch();
  } finally { s1.close(); rmSync(join(dir, "slowls"), { force: true }); }
});

test("the sign-in form has a fixed username beside the passphrase, so a password manager can save and fill it", () => {
  const page = readFileSync(new URL("./page.html", import.meta.url), "utf8");
  const form = page.match(/<form class="login"[\s\S]*?<\/form>/)?.[0] ?? "";
  assert.match(form, /<input[^>]*autocomplete="username"[^>]*>/);
  assert.match(form, /<input[^>]*name="username"[^>]*value="task-board"[^>]*>|<input[^>]*value="task-board"[^>]*name="username"[^>]*>/);
  assert.match(form, /<input[^>]*type="password"[^>]*name="password"[^>]*autocomplete="current-password"[^>]*>/);
});

// a card the lead keeps open for a run (task card wait)
test("a card waiting on a run in progress is held in Working with no wake; a finished run wakes the lead once with how it ended", async () => {
  rmSync(clockFile(), { force: true }); writeFileSync(log, "");
  const s1 = await quiet(), b = `http://127.0.0.1:${s1.address().port}`, h = { "content-type": "application/json", origin: `http://127.0.0.1:${s1.address().port}` };
  try {
    await s1.watch(); await s1.watch();
    const lines = readFileSync(log, "utf8").split("\n");
    assert.ok(lines.includes("gh run view 501 -R o/r --json status,conclusion"));
    assert.deepEqual(lines.filter((l) => l.startsWith("work task send rollout lead ")), ["work task send rollout lead Owner: Available. Board: c2 (Pager rules): the deploy finished: success. Close the card or act on it."]);
    assert.equal(readClock().clock["rollout/c1"], undefined, "no clock while the run runs");
    assert.equal(readClock().runs["https://github.com/o/r/actions/runs/501"].status, "in_progress", "the desk reads the runs from the file");
    const ck = (await fetch(b + "/api/login", { method: "POST", headers: h, body: JSON.stringify({ pass: "open sesame" }) })).headers.get("set-cookie").split(";")[0];
    const t = (await (await fetch(b + "/api/state", { headers: { cookie: ck } })).json()).tasks.find((x) => x.id === "rollout");
    assert.deepEqual(t.working.map((c) => [c.id, c.col, c.line]), [["c1", "run", "Waiting on the prod roll · run in progress"], ["c2", "lead", "the deploy finished: success, waiting on the lead, told just now"]]);
  } finally { s1.close(); }
});

test("card wait set again on the same run (a rerun) reads the run again instead of keeping its old result", async () => {
  rmSync(clockFile(), { force: true });
  const s1 = await quiet(), b = `http://127.0.0.1:${s1.address().port}`, h = { "content-type": "application/json", origin: `http://127.0.0.1:${s1.address().port}` };
  try {
    await s1.watch();
    const ts = JSON.parse(readFileSync(join(dir, "tasks.json"), "utf8")), c2 = ts.find((t) => t.id === "rollout").cards[1];
    c2.wait = { ...c2.wait, at: new Date(Date.now() + 1000).toISOString() };
    writeFileSync(join(dir, "tasks.json"), JSON.stringify(ts)); writeFileSync(join(dir, "runs", "502.json"), JSON.stringify({ status: "in_progress", conclusion: "" }));
    await new Promise((r) => setTimeout(r, 1100));
    await s1.watch();
    const ck = (await fetch(b + "/api/login", { method: "POST", headers: h, body: JSON.stringify({ pass: "open sesame" }) })).headers.get("set-cookie").split(";")[0];
    const t = (await (await fetch(b + "/api/state", { headers: { cookie: ck } })).json()).tasks.find((x) => x.id === "rollout");
    assert.equal(t.working.find((c) => c.id === "c2").col, "run");
  } finally {
    s1.close(); writeFileSync(join(dir, "tasks.json"), JSON.stringify(TASKS)); writeFileSync(join(dir, "runs", "502.json"), JSON.stringify({ status: "completed", conclusion: "success" }));
  }
});

test("GitHub unreachable at start: a run read before keeps its result, and nobody hears it cannot be read", async () => {
  rmSync(clockFile(), { force: true });
  const s1 = await quiet(); try { await s1.watch(); } finally { s1.close(); }
  writeFileSync(log, ""); writeFileSync(join(dir, "rundown"), "");
  const s2 = await quiet();
  try {
    await s2.watch();
    assert.deepEqual(readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("work task send rollout lead")), []);
    assert.equal(readClock().clock["rollout/c2"].why, "ran");
  } finally { s2.close(); rmSync(join(dir, "rundown"), { force: true }); }
});

// Land refused only for the lead's review record (Epic 11 #1496): the board waits on the lead, then lands it itself
test("Land refused for want of the lead's review record waits on the lead, wakes it once, and lands once the record exists", async () => {
  const cookie = await login(); rmSync(clockFile(), { force: true }); writeFileSync(log, "");
  writeFileSync(join(dir, "norec-7.json"), verdict("deny", `refused: no merge-ok record for PR #7 at ${H}. After verify, run: work merge-ok write o/r 7 --head ${H} --verify <line> --verifier met --review ok.`));
  try {
    // the owner's answer is recorded already (as after a first Land), so `work ask open` reports the ask approved
    writeFileSync(join(dir, "asks.json"), JSON.stringify([{ ...ASKS[0], state: "approved", prs: [{ ...ASKS[0].prs[0], key: "a", by: "owner" }] }]));
    assert.equal((await post("/api/land", { id: "a-9", action: "land" }, { cookie })).status, 202);
    const last = await landed(cookie);
    assert.deepEqual([last.ok, last.msg], [false, "o/r#7: waiting on the lead's review record"]);
    assert.doesNotMatch(readFileSync(log, "utf8"), /--state failed/);
    assert.equal((readClock().records?.["o/r#7"] ?? readClock().recordAdds?.["o/r#7"]).head, H, "kept in the clock file");
    writeFileSync(log, ""); await srv.watch(); await srv.watch();
    const sent = readFileSync(log, "utf8").split("\n").filter((l) => l.includes("Write the review record"));
    assert.deepEqual(sent, [`work task send device-apps lead Owner: Available. Board: Write the review record for o/r#7 at ${H} after a fresh review: work merge-ok write o/r 7 --head ${H} --verify <line> --verifier met --review ok. The owner's Merge is already recorded; the board lands it once the record exists.`]);
    assert.match(readFileSync(log, "utf8"), new RegExp(`^work merge-ok check o/r 7 ${H}$`, "m"));
    const s = await (await fetch(base + "/api/state", { headers: { cookie } })).json(), a = s.land.asks.find((x) => x.id === "a-9"), t = s.tasks[0];
    assert.deepEqual([a.prs[0].status, a.prs[0].why, a.record], ["record", "Waiting on the lead's review record", true]);
    assert.deepEqual([t.lands.includes("a-9"), t.landsWorking], [false, ["a-9"]], "in Working, not Needs you, while the lead has it");
    writeFileSync(join(dir, "record"), ""); writeFileSync(log, "");
    await srv.watch();
    const calls = readFileSync(log, "utf8");
    assert.match(calls, /^hook$/m, "still through the hook");
    assert.match(calls, new RegExp(`^gh pr merge 7 --squash --match-head-commit ${H} -R o/r --delete-branch$`, "m"));
    assert.equal(readClock().records?.["o/r#7"], undefined);
    writeFileSync(log, ""); await srv.watch();
    assert.doesNotMatch(readFileSync(log, "utf8"), /merge-ok check|pr merge/, "a landed record wait is not checked or landed again");
  } finally { for (const f of ["norec-7.json", "record", "approved"]) rmSync(join(dir, f), { force: true }); writeFileSync(join(dir, "asks.json"), JSON.stringify(ASKS)); }
});

test("a record wait never answers or lands an ask the owner has not approved, and survives a failed read of the asks", async () => {
  const f = readClock(); f.records = { "o/r#7": { ask: "a-9", repo: "o/r", pr: 7, head: H, at: new Date().toISOString() } }; delete f.recordAdds;
  writeFileSync(clockFile(), JSON.stringify(f)); writeFileSync(join(dir, "record"), ""); writeFileSync(log, "");
  const s1 = await quiet();
  try {
    await s1.watch();
    const calls = readFileSync(log, "utf8");
    assert.doesNotMatch(calls, /ask answer|pr merge/, "a-9 is still waiting for the owner");
    writeFileSync(join(dir, "askdown"), "");
    const s2 = await quiet(); try { await s2.watch(); } finally { s2.close(); }
    assert.equal(readClock().records?.["o/r#7"]?.ask, "a-9", "the asks could not be read: the wait stays");
  } finally { s1.close(); for (const x of ["record", "askdown"]) rmSync(join(dir, x), { force: true }); }
});

test("a record wait the desk added and the board landed in the same pass is not taken in again", async () => {
  const f = readClock(); delete f.records; f.recordAdds = { "o/r#7": { ask: "a-9", repo: "o/r", pr: 7, head: H, at: new Date().toISOString() } };
  writeFileSync(clockFile(), JSON.stringify(f)); writeFileSync(join(dir, "record"), "");
  writeFileSync(join(dir, "asks.json"), JSON.stringify([{ ...ASKS[0], state: "approved", prs: [{ ...ASKS[0].prs[0], key: "a", by: "owner" }] }]));
  const s1 = await quiet();
  try {
    await s1.watch();
    assert.match(readFileSync(log, "utf8"), /pr merge 7/);
    writeFileSync(log, ""); await s1.watch();
    assert.doesNotMatch(readFileSync(log, "utf8"), /merge-ok check|pr merge/);
    assert.equal(readClock().records?.["o/r#7"], undefined);
  } finally { s1.close(); rmSync(join(dir, "record"), { force: true }); writeFileSync(join(dir, "asks.json"), JSON.stringify(ASKS)); }
});

// owner presence (kuchbhi#1518)
const presFile = () => join(dir, "handoffs", "tasks", ".presence.json");
const ahead = () => new Date(Date.now() + 3 * 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
const signedIn = async (srv1) => {
  const b = `http://127.0.0.1:${srv1.address().port}`, h = { "content-type": "application/json", origin: `http://127.0.0.1:${srv1.address().port}` };
  const cookie = (await fetch(b + "/api/login", { method: "POST", headers: h, body: JSON.stringify({ pass: "open sesame" }) })).headers.get("set-cookie").split(";")[0];
  return { get: async (path) => (await fetch(b + path, { headers: { cookie } })).json(), post: (path, body) => fetch(b + path, { method: "POST", headers: { ...h, cookie }, body: JSON.stringify(body) }) };
};

test("the phone sets the mode through task presence, and only Available or Away with a UTC end time", async () => {
  const cookie = await login(); writeFileSync(log, ""); const u = ahead();
  assert.equal((await post("/api/presence", { mode: "away", until: u }, { cookie })).status, 200);
  assert.match(readFileSync(log, "utf8"), new RegExp(`^work task presence set away --until ${u}$`, "m"));
  assert.equal((await post("/api/presence", { mode: "available" }, { cookie })).status, 200);
  assert.match(readFileSync(log, "utf8"), /^work task presence set available$/m);
  assert.equal((await post("/api/presence", { mode: "remote" }, { cookie })).status, 400);
  assert.equal((await post("/api/presence", { mode: "away", until: "-x" }, { cookie })).status, 400);
  assert.equal((await post("/api/presence", { mode: "away" })).status, 401);
});

test("the state carries the mode from its file, an end time in the past reads as Available, and Away shows the cap", async () => {
  rmSync(clockFile(), { force: true }); // no Declines left by earlier tests: c7 is a Land card
  writeFileSync(presFile(), JSON.stringify({ mode: "away", until: "2020-01-01T18:00:00Z", at: "2020-01-01T10:00:00Z" }));
  // a settled ask (its one PR landed) waits on nobody
  writeFileSync(join(dir, "asks.json"), JSON.stringify([...ASKS, { ...ASKS[0], id: "a-10", prs: [{ id: "a-10", repo: "o/r", pr: 8, head: H }] }]));
  writeFileSync(join(dir, "prs", "8.json"), JSON.stringify({ state: "MERGED", headRefOid: H, statusCheckRollup: [] }));
  const s1 = await quiet();
  try {
    const api = await signedIn(s1);
    assert.equal((await api.get("/api/state")).owner.mode, "available");
    const u = ahead(); writeFileSync(presFile(), JSON.stringify({ mode: "away", until: u, at: new Date().toISOString() }));
    const st = await api.get("/api/state"), t = st.tasks[0];
    assert.deepEqual([st.owner.mode, st.owner.until], ["away", u]);
    assert.equal(t.capLine, "Waiting on you: 5 of 3 · new work starts only if it finishes without you", "the lead's goal, c2, c4, c7's Land and the landing ask a-9; a-10 landed");
  } finally { s1.close(); rmSync(presFile(), { force: true }); writeFileSync(join(dir, "asks.json"), JSON.stringify(ASKS)); rmSync(join(dir, "prs", "8.json"), { force: true }); }
});

test("a mode change tells each open task's lead one line, once, and later wakes start with the mode", async () => {
  rmSync(clockFile(), { force: true }); rmSync(presFile(), { force: true }); writeFileSync(log, "");
  const s1 = await quiet();
  try {
    await s1.watch();
    const told = () => readFileSync(log, "utf8").split("\n").filter((l) => / lead Owner: Away until \d\d:\d\d\. Keep working\./.test(l));
    assert.deepEqual(told(), [], "the first look tells nobody");
    writeFileSync(presFile(), JSON.stringify({ mode: "away", until: ahead(), at: new Date().toISOString() }));
    await s1.watch(); await s1.watch();
    assert.deepEqual(told().map((l) => l.split(" ")[3]), ["device-apps", "rollout"]);
    const f = readClock(); delete f.clock["device-apps/c8"]; writeFileSync(clockFile(), JSON.stringify(f));
  } finally { s1.close(); }
  writeFileSync(log, "");
  const s2 = await quiet();
  try {
    await s2.watch();
    assert.ok(readFileSync(log, "utf8").split("\n").some((l) => /^work task send device-apps lead Owner: Away until \d\d:\d\d\. Board: c8 /.test(l)), "a wake starts with the mode");
  } finally { s2.close(); rmSync(presFile(), { force: true }); }
});

test("a stored guess shows as a chip, and the return summary lists it with what waits, landed and was parked", async () => {
  const from = new Date(Date.now() - 3600_000).toISOString(), to = new Date().toISOString();
  const ts = JSON.parse(readFileSync(join(dir, "tasks.json"), "utf8"));
  ts[0].cards.find((c) => c.id === "c8").guesses = [{ text: "the window stays 14 days", at: new Date(Date.now() - 1800_000).toISOString() }];
  writeFileSync(join(dir, "tasks.json"), JSON.stringify(ts));
  writeFileSync(presFile(), JSON.stringify({ mode: "available", until: null, at: to, last_away: { from, to } }));
  rmSync(clockFile(), { force: true });
  const s1 = await quiet();
  try {
    const st = await (await signedIn(s1)).get("/api/state"), t = st.tasks[0], c8 = [...t.needs, ...t.working, ...t.rest].find((c) => c.id === "c8");
    assert.equal(c8.guess, "guess: the window stays 14 days");
    assert.equal(t.summary.checks, 1);
    assert.deepEqual(t.checks.map((x) => [x.id, x.guesses.map((y) => y.text)]), [["c8", ["the window stays 14 days"]]], "the check is in the state for Needs you");
    assert.equal(t.summary.waits.length, 5);
    assert.deepEqual([t.summary.from, t.summary.to], [from, to]);
    assert.equal(t.capLine, null, "no cap while Available");
  } finally { s1.close(); writeFileSync(join(dir, "tasks.json"), JSON.stringify(TASKS)); rmSync(presFile(), { force: true }); }
});

test("a phone message to the lead starts with the owner's mode; a card's message does not", async () => {
  const cookie = await login(); writeFileSync(log, "");
  writeFileSync(presFile(), JSON.stringify({ mode: "away", until: null, at: new Date().toISOString() }));
  try {
    assert.equal((await post("/api/act", { action: "send", task: "device-apps", card: "lead", text: "Status?" }, { cookie })).status, 200);
    assert.equal((await post("/api/act", { action: "send", task: "device-apps", card: "c2", text: "Status?" }, { cookie })).status, 200);
    const l = readFileSync(log, "utf8");
    assert.match(l, /^work task send device-apps lead Owner: Away\. Status\?$/m);
    assert.match(l, /^work task send device-apps c2 Status\?$/m);
  } finally { rmSync(presFile(), { force: true }); }
});

test("a mode line that fails waits out the wake backoff, and the clock file keeps only open tasks' said and seen", async () => {
  rmSync(clockFile(), { force: true }); rmSync(presFile(), { force: true });
  const s1 = await quiet();
  try {
    await s1.watch();
    const f = readClock(); f.said.gone = "available@"; f.seen = { "device-apps@2026-12-05T10:00:00Z": "x", "gone@2026-12-05T10:00:00Z": "x" };
    writeFileSync(clockFile(), JSON.stringify(f));
  } finally { s1.close(); }
  writeFileSync(presFile(), JSON.stringify({ mode: "away", until: null, at: new Date().toISOString() }));
  writeFileSync(join(dir, "sendfail"), ""); writeFileSync(log, "");
  const s2 = await quiet();
  try {
    await s2.watch(); await s2.watch();
    const tries = readFileSync(log, "utf8").split("\n").filter((l) => /^work task send device-apps lead Owner: Away\. Keep working/.test(l));
    assert.equal(tries.length, 1, "tried again only after its backoff");
    const c = readClock();
    assert.deepEqual(Object.keys(c.said).sort(), ["device-apps", "rollout"]);
    assert.deepEqual(Object.keys(c.seen), ["device-apps@2026-12-05T10:00:00Z"]);
  } finally { s2.close(); rmSync(join(dir, "sendfail"), { force: true }); rmSync(presFile(), { force: true }); }
});

test("a pass whose task read fails keeps what each lead was told and the dismissed summaries", async () => {
  rmSync(clockFile(), { force: true }); rmSync(presFile(), { force: true });
  const s1 = await quiet();
  try {
    await s1.watch();
    const f = readClock(); f.seen = { "device-apps@2026-12-05T10:00:00Z": "x" }; writeFileSync(clockFile(), JSON.stringify(f));
    writeFileSync(join(dir, "lsfail"), ""); await s1.watch(); rmSync(join(dir, "lsfail"));
    writeFileSync(presFile(), JSON.stringify({ mode: "away", until: null, at: new Date().toISOString() })); writeFileSync(log, "");
    await s1.watch();
    const told = readFileSync(log, "utf8").split("\n").filter((l) => / lead Owner: Away\. Keep working\./.test(l)).map((l) => l.split(" ")[3]);
    assert.deepEqual(told, ["device-apps", "rollout"], "the change is told after the failed read");
    assert.deepEqual(Object.keys(readClock().seen), ["device-apps@2026-12-05T10:00:00Z"]);
  } finally { s1.close(); rmSync(join(dir, "lsfail"), { force: true }); rmSync(presFile(), { force: true }); }
});
