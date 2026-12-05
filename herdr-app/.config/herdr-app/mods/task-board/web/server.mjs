// The task board on the phone (kuchbhi#1422): a small server on the Mac that serves page.html and the board's data,
// and runs the same `work task` commands the desk board runs. NPM fronts it as tasks.homelab.codeunbound.dev; only the
// proxy may connect (peerOk), every action is a POST from the page's own origin, and every request needs a session.
// Run: node server.mjs (serve) · node server.mjs set-pass (store a passphrase hash, read from stdin)
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, createReadStream, statSync, realpathSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream";
import { actArgs, presenceArgs, cardOf, safeFile, hashPass, checkPass, Sessions, originOk, peerOk, clientAddr, safeHref } from "./guard.js";
import { columns, gateLinks, gateCommands, headline, lastAnswer, leadState, lastActivity, whyText, fullText, logPath,
  nextLeads, stuckEpics, epicSubs, EPICS_QUERY, landView, land, leadOverview, bodyParts, askKind, landFor, answerParts,
  checksState, landWho, hookInput, hookVerdict, prRef, boardClock, waitLine, landCard, markTold, wakeBackoff, takeTold, recordClock, runRef, runDue, runRecord,
  presenceOf, withOwner, leadArgs, presenceTells, ownerItems, capLine, awayLog, awaySummary, guessChip, checkItems, untilOptions } from "../lib.js";

const here = dirname(fileURLToPath(import.meta.url));
const TYPES = { ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".svg": "image/svg+xml", ".html": "text/html; charset=utf-8", ".md": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".json": "application/json", ".pdf": "application/pdf", ".log": "text/plain; charset=utf-8" };

const run = (cmd, args, env, timeout = 60_000) => new Promise((res) => execFile(cmd, args, { env, timeout, maxBuffer: 16 << 20 }, (err, stdout, stderr) =>
  res({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) })));

function cookies(req) { return Object.fromEntries(String(req.headers.cookie ?? "").split(";").map((c) => c.trim().split("=")).filter((p) => p.length === 2)); }
function body(req) { return new Promise((res) => { let s = ""; req.on("data", (d) => { s += d; if (s.length > 64_000) req.destroy(); }); req.on("end", () => { try { res(JSON.parse(s || "{}")); } catch { res(null); } }); }); }
function send(res, code, data, type = "application/json") {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(type === "application/json" ? JSON.stringify(data) : data);
}

export async function start({ host = "192.168.29.140", port = 8770, allow = ["192.168.29.155", "192.168.29.140", "127.0.0.1"], home = homedir(),
  passFile = join(homedir(), ".config", "task-board-web", "pass.hash"), roots = [join(homedir(), "workspace"), join(homedir(), "handoffs")],
  path = [join(homedir(), ".local", "bin"), "/opt/homebrew/bin", join(homedir(), ".local", "share", "fnm", "aliases", "default", "bin"), "/usr/local/bin", "/usr/bin", "/bin"].join(":"), tickMs = 300_000, watchMs = 30_000, beatMs = 60_000 } = {}) {
  const env = { ...process.env, PATH: path, HOME: home }, sessions = new Sessions();
  // null when the read fails, so a pass can tell "no tasks" from "could not read them"
  const readTasks = async () => { const r = await run("work", ["task", "ls"], env); if (r.code !== 0) return null; try { return JSON.parse(r.stdout).filter((t) => t.state === "open"); } catch { return null; } };
  const tasks = async () => (await readTasks()) ?? [];
  const terms = async () => {
    const r = await run("hc", ["ls", "--json"], env); let list = [];
    try { list = JSON.parse(r.stdout).terminals ?? []; } catch {}
    return Object.fromEntries(list.map((t) => [t.address, { address: t.address, name: t.name ?? null, state: t.state, status: typeof t.status === "object" ? t.status?.state : t.status }]));
  };
  const said = async (cwd, session) => {
    if (!session) return null;
    const r = await run("sh", ["-c", 'tail -c 8000000 "$1" 2>/dev/null | grep -F \'"type":"assistant"\' | tail -n 5', "sh", logPath(home, cwd, session)], env);
    return lastActivity(r.stdout);
  };

  // Ready to land (kuchbhi#1435): the owner's landing asks and each PR as GitHub shows it. The page polls every 5s, so the
  // list is read at most every 30s; Land and Decline always read it again, so nothing lands on old data.
  const LAND_MS = 30_000, hook = join(home, "workspace/vasu/homelab/scripts/claude-global/merge-green.sh");
  let landCache = null, landing = null, landLast = null;
  const readLand = async () => {
    const r = await run("work", ["ask", "open", "--kind", "merge"], env); let asks = null;
    try { asks = JSON.parse(r.stdout); } catch {}
    // ok: the asks were read; an empty list from a failed read must not end anything
    const ok = r.code === 0 && Array.isArray(asks);
    if (!Array.isArray(asks)) asks = [];
    const views = {};
    await Promise.all([...new Set(asks.flatMap((a) => a.prs.map((p) => `${p.repo}#${p.pr}`)))].map(async (ref) => {
      const [repo, n] = ref.split("#"), v = await run("gh", ["pr", "view", n, "-R", repo, "--json", "state,headRefOid,statusCheckRollup"], env);
      try { if (v.code === 0) views[ref] = JSON.parse(v.stdout); } catch {}
    }));
    return { asks, views, ok };
  };
  // the data itself, never the cache: a Land clears the cache while a read is out
  const landData = async () => {
    if (!landCache || Date.now() - landCache.at > LAND_MS) { const data = await readLand(); landCache = { at: Date.now(), data }; return data; }
    return landCache.data;
  };
  const landList = async () => {
    const { asks, views } = await landData();
    return asks.map((a) => landView(a, views, { records, clock })).filter((v) => !v.settled);
  };

  // The one clock (kuchbhi#1474): this server always runs, so it reads each card's PR (at most every 60s), asks the landing hook
  // who may land a green one (once per head, again after 10 minutes), keeps the clock (lib.js boardClock) in a file next to the task
  // files, and sends the lead's wakes. The desk board reads the file; it sends wakes only while this server is not running.
  // The owner's Declines live in the same file: the desk adds its own under "adds", which a save takes in under the file's lock.
  const WAIT_FILE = join(home, "handoffs", "tasks", ".waiting.json"), LOCK = `${WAIT_FILE}.lock`, PR_MS = 60_000, WHO_MS = 600_000;
  // records: PRs of approved landing asks the hook refused only for want of the lead's review record ({ref: {ask, repo, pr, head, at}})
  let clock = {}, facts = {}, prevCols = null, declined = {}, runs = {}, records = {};
  // owner presence (kuchbhi#1518): the mode is read from its file on every use, so an end time lapses with no timer; told = what
  // each task's lead was last told of it; away = the away log the return summary reads
  const PRESENCE = join(home, "handoffs", "tasks", ".presence.json");
  const presence = () => { try { return presenceOf(JSON.parse(readFileSync(PRESENCE, "utf8"))); } catch { return presenceOf(null); } };
  let told = null, away = null, openIds = null;
  const readFile = () => { try { return JSON.parse(readFileSync(WAIT_FILE, "utf8")); } catch { return {}; } };
  const prRead = {}, whoOf = {}, failed = {}, runRead = {};
  { const f = readFile(); clock = f.clock ?? {}; declined = f.declined ?? {}; prevCols = f.cols ?? null; records = { ...f.records, ...f.recordAdds }; told = f.said ?? null; away = f.away ?? null;
    // the last facts stand in until GitHub answers, so an unreadable GitHub at start moves no card and wakes nobody
    for (const [u, x] of Object.entries(f.prs ?? {})) prRead[u] = { at: 0, f: x };
    // each saved run fact keeps when it was read, so it still answers its wait while GitHub is unreachable at start
    for (const [u, x] of Object.entries(f.runs ?? {})) runRead[u] = { at: x.at ?? 0, f: x }; }
  // the lock is a directory, as for the desk; one left by a crash is taken after 10 seconds
  const lock = async () => {
    for (let i = 0; ; i++) {
      try { mkdirSync(LOCK); return; } catch {}
      try { if (i >= 200 || Date.now() - statSync(LOCK).mtimeMs > 10_000) { rmSync(LOCK, { recursive: true, force: true }); continue; } } catch {}
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  // read, change and write the file under its lock
  const edit = async (fn) => {
    mkdirSync(dirname(WAIT_FILE), { recursive: true });
    await lock();
    try { const f = fn(readFile()); writeFileSync(`${WAIT_FILE}.tmp`, JSON.stringify(f)); renameSync(`${WAIT_FILE}.tmp`, WAIT_FILE); }
    finally { rmSync(LOCK, { recursive: true, force: true }); }
  };
  // a save takes in what was added meanwhile: Declines (adds) and what the desk told while this server was down (toldAdds)
  const save = (at) => edit((f) => {
    Object.assign(declined, f.adds ?? {}); clock = takeTold(clock, f.toldAdds);
    for (const [ref, r] of Object.entries(f.recordAdds ?? {})) if (!(ended[ref] >= r.at)) records[ref] = r;
    // seen: the return summaries the desk dismissed, by task@end; a closed task's leave
    const seen = Object.fromEntries(Object.entries(f.seen ?? {}).filter(([k]) => !openIds || openIds.has(k.split("@")[0])));
    return { at, prs: facts, runs, clock, cols: prevCols, declined, records, said: told, away, seen };
  });
  // the time a pass starts, so a long pass never reads as a stopped server to the desk
  const stamp = () => edit((f) => ({ ...f, at: new Date().toISOString() }));
  const prFacts = async (url) => {
    if (prRead[url] && Date.now() - prRead[url].at < PR_MS) return prRead[url].f;
    const r = await run("gh", ["pr", "view", url, "--json", "state,headRefOid,statusCheckRollup"], env);
    let v = null; try { if (r.code === 0) v = JSON.parse(r.stdout); } catch {}
    if (!v?.state) return prRead[url]?.f; // GitHub unreadable: keep the last read
    const f = { state: v.state, head: v.headRefOid, ...checksState(v.statusCheckRollup) }, ref = prRef(url), key = `${ref}@${f.head}`;
    if (ref && f.state === "OPEN" && f.checks === "green") {
      if (!whoOf[key] || Date.now() - whoOf[key].at > WHO_MS) {
        const [repo, n] = ref.split("#"), h = await run("sh", ["-c", 'printf %s "$1" | bash "$2"', "sh", hookInput(repo, n, f.head, home), hook], env);
        const verdict = hookVerdict(h.stdout), who = landWho(verdict);
        // customers see it: the lead raises the landing ask with a preview link (the plugin's own list, which the hook keeps too)
        const preview = who === "owner" && (await run("work", ["pr-customer", repo, n], env)).code === 0;
        if (who) whoOf[key] = { who: preview ? "preview" : who, at: Date.now() };
      }
      if (whoOf[key]) f.who = whoOf[key].who;
    }
    prRead[url] = { at: Date.now(), f }; return f;
  };
  const runFacts = async (url, wait) => {
    const x = runRead[url], ref = runRef(url);
    if (!ref || !runDue(x, wait)) return x?.at >= Date.parse(wait.at) ? x.f : undefined; // a read from before this wait is no answer
    const r = await run("gh", ["run", "view", ref.id, "-R", ref.repo, "--json", "status,conclusion"], env);
    let v = null; try { if (r.code === 0) v = JSON.parse(r.stdout); } catch {}
    // unreadable: this wait's last good read still answers; none is an unread run, with the clock
    runRead[url] = runRecord(x, v);
    return runRead[url].at >= Date.parse(wait.at) ? runRead[url].f : undefined;
  };
  // each PR waiting on the lead's review record: once `work merge-ok check` finds the record, the landing chain runs again, through
  // the hook as always; a wait whose ask is gone, landed or held ends
  const landRecorded = async ({ asks, ok }) => {
    for (const [ref, r] of Object.entries(records)) {
      const a = asks.find((x) => x.id === r.ask), p = a?.prs.find((x) => `${x.repo}#${x.pr}` === ref);
      if (ok && (!p || p.progress === "landed" || p.key === "b" || p.head !== r.head)) { gone(ref); continue; }
      // only an ask the owner approved: land() answers a waiting ask itself, which here would be an approval nobody gave
      if (a?.state !== "approved" || landing || (await run("work", ["merge-ok", "check", r.repo, String(r.pr), r.head], env)).code !== 0) continue;
      landing = a.id;
      try {
        const out = await land(a, { [ref]: { state: "OPEN", headRefOid: r.head } }, { exec: (cmd, args) => run(cmd, args, env), hook, cwd: home });
        landLast = { id: a.id, title: a.title, ok: out.ok, msg: out.msg, at: Date.now() };
        if (!out.record) gone(ref);
      } finally { landing = null; landCache = null; }
    }
  };
  // a record wait that ended: a save skips an add for it from before it ended, so it is not taken in and landed again
  const ended = {};
  const gone = (ref) => { delete records[ref]; ended[ref] = new Date().toISOString(); };
  // a Land the hook refused only for the lead's review record: kept, through the file like a Decline, so a pass running now keeps it
  const waitRecord = async (a, rec) => {
    const r = { ask: a.id, repo: rec.repo, pr: rec.pr, head: rec.head, at: new Date().toISOString() };
    records[rec.ref] = r; await edit((f) => ({ ...f, recordAdds: { ...f.recordAdds, [rec.ref]: r } }));
  };
  const openAsks = async () => (await landData()).asks;
  const pass = async () => {
    await stamp();
    const [read, tm, landed] = await Promise.all([readTasks(), terms(), landData()]), ts = read ?? [], asks = landed.asks, got = {};
    const urls = [...new Set(ts.flatMap((t) => t.cards.filter((c) => /^https:\/\/github\.com\//.test(c.pr ?? "") && c.state !== "done" && c.state !== "parked").map((c) => c.pr)))];
    await Promise.all(urls.map(async (u) => { const f = await prFacts(u); if (f) got[u] = f; }));
    // the runs cards are kept open for (task card wait), read like the PRs; a finished run is never read again
    // one read per run, for the newest wait on it
    const newest = {};
    for (const w of ts.flatMap((t) => t.cards.filter((c) => c.wait?.url && c.state !== "done" && c.state !== "parked").map((c) => c.wait)))
      if (!newest[w.url] || w.at > newest[w.url].at) newest[w.url] = w;
    const ran = {}, waits = Object.values(newest);
    await Promise.all(waits.map(async (w) => { const f = await runFacts(w.url, w); if (f) ran[w.url] = f; }));
    const at = new Date().toISOString();
    Object.assign(declined, readFile().adds ?? {}); clock = takeTold(clock, readFile().toldAdds);
    for (const [ref, r] of Object.entries(readFile().recordAdds ?? {})) if (!(ended[ref] >= r.at)) records[ref] = r;
    await landRecorded(landed);
    const r = boardClock({ tasks: ts, terms: tm, prs: got, prev: clock, prevCols, declined, asks, runs: ran, at });
    // the lead's review record: its entries join the clock, its wakes the others
    const rc = recordClock({ records, asks, tasks: ts, terms: tm, prev: clock, at });
    Object.assign(r.clock, rc.clock); r.wake.push(...rc.wake);
    // a failed task read tells nobody and keeps what each lead was told and the dismissed summaries
    const p = presence(), pt = read ? presenceTells({ tasks: ts, terms: tm, said: told, p }) : { tell: [], said: told };
    for (const x of pt.tell) {
      // a line that failed stays untold and waits out the wakes' backoff
      const k = `mode:${x.task}`;
      if (failed[k]?.next > Date.now()) { pt.said[x.task] = told[x.task]; continue; }
      const y = await run("work", ["task", "send", x.task, "lead", x.text], env);
      if (y.code === 0) { delete failed[k]; continue; }
      pt.said[x.task] = told[x.task]; const n = (failed[k]?.n ?? 0) + 1; failed[k] = { n, next: Date.now() + wakeBackoff(n) };
      console.error(`presence ${x.task} (exit ${y.code}, try ${n}): ${y.stderr.trim()}`);
    }
    told = pt.said; if (read) openIds = new Set(ts.map((t) => t.id));
    for (const w of r.wake) {
      // a wake that failed waits out its backoff (30s, 2m, 10m, then 30m) instead of trying every pass
      if (failed[w.task]?.next > Date.now()) continue;
      const x = await run("work", ["task", "send", w.task, "lead", withOwner(w.text, p)], env);
      if (x.code === 0) { markTold(r.clock, w.keys, at); delete failed[w.task]; continue; }
      const n = (failed[w.task]?.n ?? 0) + 1; failed[w.task] = { n, next: Date.now() + wakeBackoff(n) };
      console.error(`wake ${w.task} (exit ${x.code}, try ${n}): ${x.stderr.trim()}`);
    }
    away = awayLog(away, r.cols, prevCols, p, at);
    facts = got; runs = ran; clock = r.clock; prevCols = r.cols; declined = r.declined;
    await save(at);
  };
  // one pass at a time: a pass asked for while one runs is that pass
  let running = null;
  // while a pass runs, its time is written again every minute too: a pass longer than 2 minutes is still a running server
  const watch = () => (running ??= (async () => {
    const beat = setInterval(() => stamp().catch(() => {}), beatMs);
    try { await pass(); } finally { clearInterval(beat); }
  })().catch((e) => console.error(`watch: ${e?.message ?? e}`)).finally(() => { running = null; }));
  const first = watch();

  async function state() {
    await first;
    const [ts, tm] = await Promise.all([tasks(), terms()]), asks = await landList(), raw = await openAsks(), now = Date.now(), p = presence();
    return { at: now, owner: { ...p, options: untilOptions(now) }, land: { running: landing, last: landLast, asks },
      tasks: await Promise.all(ts.map(async (t) => {
      const g = columns(t, { terms: tm, prs: facts, waits: clock, declined, asks: raw, runs, now });
      const gateOf = (x) => (x ? { kind: x.kind, text: x.text, at: x.at, headline: headline(x.text), links: gateLinks(x.text).map((l) => ({ label: l.label, href: safeHref(l.url) })).filter((l) => l.href), commands: gateCommands(x.text),
        ...(x.kind === "answer" ? { parts: answerParts(x.text) } : {}), ...(Array.isArray(x.questions) ? { questions: x.questions } : {}) } : null);
      const card = async (c) => {
        const words = c.id === "lead" ? null : await said(t.cwd, c.session);
        return { id: c.id, title: c.title, issue: c.issue ?? null, col: c.col, terminal: c.terminal ?? null, name: tm[c.terminal]?.name ?? null,
          now: words ? whyText(words, "") : "", lastAnswer: lastAnswer(c), note: c.note ?? null, pr: /^https:\/\//i.test(c.pr ?? "") ? c.pr : null,
          gate: gateOf(c.gate), kind: askKind(c), line: waitLine(c, now), guess: guessChip(c) };
      };
      const lead = tm[t.lead?.terminal], leadSaid = await said(t.cwd, t.lead?.session);
      // while Away, how many items wait on the owner (of 3); back to Available, what happened while away, from board facts
      const items = ownerItems(t, g, asks), summary = p.mode === "available" && p.last_away?.from ? awaySummary(t, g, asks, away, p.last_away) : null;
      return { id: t.id, kind: t.kind ?? "lead", capLine: capLine(items, p), summary, checks: checkItems(t).map((x) => ({ ...x, pr: /^https:\/\//i.test(x.pr ?? "") ? x.pr : null })), line: t.line, cwd: t.cwd, finish: t.finish || null, proposed: t.lead?.gate?.kind === "finish" ? t.lead.gate.text : null,
        // an ask waiting on the lead's review record sits in Working until its 30 minutes are up
        lands: landFor(t.line, asks, Object.values(g).flat()).filter((a) => !a.record || a.stuck).map((a) => a.id),
        landsWorking: landFor(t.line, asks, Object.values(g).flat()).filter((a) => a.record && !a.stuck).map((a) => a.id), lead: { terminal: t.lead?.terminal ?? null, name: lead?.name ?? null, state: leadState(lead), message: leadSaid ? fullText(leadSaid) : "" },
        needs: await Promise.all(g.needs.map(card)), working: await Promise.all(g.working.map(card)),
        rest: await Promise.all([...g.queued, ...g.done].map(card)) };
    })) };
  }

  const srv = createServer(async (req, res) => {
    try {
      if (!peerOk(req.socket.remoteAddress, allow)) { res.writeHead(403); return res.end(); }
      const url = new URL(req.url, "http://x"), signedIn = sessions.valid(cookies(req).tb_session);
      const pageHost = String(req.headers.host ?? "");
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return send(res, 200, readFileSync(join(here, "page.html")), "text/html; charset=utf-8");
      if (req.method === "POST" && !originOk(req.headers.origin, pageHost)) return send(res, 403, { error: "this action has to come from the board page" });
      if (req.method === "POST" && url.pathname === "/api/login") {
        const who = clientAddr(req.headers, req.socket.remoteAddress), b = await body(req);
        if (!sessions.tryLogin(who)) return send(res, 429, { error: "too many tries; wait 15 minutes" });
        let stored = ""; try { stored = readFileSync(passFile, "utf8").trim(); } catch {}
        if (!checkPass(b?.pass ?? "", stored)) return send(res, 403, { error: "wrong passphrase" });
        res.setHeader("set-cookie", `tb_session=${sessions.create()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${30 * 24 * 3600}; Secure`);
        return send(res, 200, { ok: true });
      }
      if (!signedIn) return send(res, 401, { error: "sign in first" });
      if (req.method === "POST" && url.pathname === "/api/logout") { sessions.revokeAll(); return send(res, 200, { ok: true }); }
      if (req.method === "GET" && url.pathname === "/api/state") return send(res, 200, await state());
      if (req.method === "GET" && url.pathname === "/api/next") {
        const [ts, r, e] = await Promise.all([tasks(), run("gh", ["project", "item-list", "1", "--owner", "zakshahq", "-L", "1000", "--format", "json"], env),
          run("gh", ["api", "graphql", "-f", `query=${EPICS_QUERY}`], env)]);
        let items; try { items = JSON.parse(r.stdout).items; } catch { return send(res, 502, { error: r.stderr.trim().split("\n").pop() || "gh project item-list failed" }); }
        let subs = null; try { subs = epicSubs(JSON.parse(e.stdout), "zakshahq/kuchbhi"); } catch {}
        return send(res, 200, { items: nextLeads(items, ts, subs), stuck: subs ? stuckEpics(items, ts, subs) : [] });
      }
      // the overview of one Next item (kuchbhi#1444): the board, the epic's sub-issues, the issue body and open asks, read fresh
      if (req.method === "GET" && url.pathname === "/api/overview") {
        const key = url.searchParams.get("key") ?? "", m = key.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
        if (!m) return send(res, 400, { error: "not an issue key" });
        const [r, e, b, a] = await Promise.all([run("gh", ["project", "item-list", "1", "--owner", "zakshahq", "-L", "1000", "--format", "json"], env),
          run("gh", ["api", "graphql", "-f", `query=${EPICS_QUERY}`], env), run("gh", ["issue", "view", m[2], "-R", m[1], "--json", "body"], env, 15_000),
          run("work", ["ask", "pending", key], env, 30_000)]);
        let items; try { items = JSON.parse(r.stdout).items; } catch { return send(res, 502, { error: r.stderr.trim().split("\n").pop() || "gh project item-list failed" }); }
        let subs = null; try { subs = epicSubs(JSON.parse(e.stdout), "zakshahq/kuchbhi"); } catch {}
        const asks = a.stdout.split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
        const o = leadOverview(key, items, subs, { asks });
        if (!o) return send(res, 404, { error: "not on the board" });
        let body = null; try { body = b.code === 0 ? JSON.parse(b.stdout).body : null; } catch {}
        return send(res, 200, { ...o, url: safeHref(o.url), ...bodyParts(body), bodyError: body === null });
      }
      if (req.method === "GET" && url.pathname === "/api/screen") {
        const t = url.searchParams.get("t") ?? "", ts = await tasks();
        if (!ts.some((x) => x.lead?.terminal === t || x.cards.some((c) => c.terminal === t))) return send(res, 404, { error: "no such session in an open task" });
        const r = await run("hc", ["read", t, "--lines", "60"], env);
        return send(res, r.code === 0 ? 200 : 502, r.stdout, "text/plain; charset=utf-8");
      }
      if (req.method === "POST" && url.pathname === "/api/presence") {
        const args = presenceArgs(await body(req));
        if (!args) return send(res, 400, { error: "the mode is available or away, with an optional UTC end time" });
        const r = await run("work", ["task", ...args], env);
        return send(res, r.code === 0 ? 200 : 409, r.code === 0 ? { ok: true } : { error: r.stderr.trim().split("\n").pop() || "not set" });
      }
      if (req.method === "POST" && url.pathname === "/api/act") {
        const b = await body(req), args = actArgs(b);
        if (args?.[0] === "new" && !(await tasks()).some((t) => t.cwd === b.cwd)) return send(res, 400, { error: "a new task starts where an open task runs" });
        if (!args) return send(res, 400, { error: "the phone cannot do that" });
        const r = await run("work", ["task", ...leadArgs(args, presence())], env);
        return send(res, r.code === 0 ? 200 : 409, { ok: r.code === 0, out: r.stdout.trim(), error: r.stderr.trim().split("\n").pop() ?? "" });
      }
      // Land answers 202 at once and lands in the background (a batch can outlast the proxy's timeout); the state's
      // land.running and land.last report it. One landing at a time; Decline only holds an ask still waiting for the owner.
      if (req.method === "POST" && url.pathname === "/api/land") {
        const b = await body(req);
        // Land or Decline on a card only the owner may land (kuchbhi#1474): the landing ask the lead would raise, then the same chain
        if (b && (b.task !== undefined || b.card !== undefined)) {
          const k = cardOf(b), text = String(b.text ?? "").trim().slice(0, 4000);
          if (!k || !["land", "decline"].includes(b.action)) return send(res, 400, { error: "the phone cannot do that" });
          if (b.action === "decline" && !text) return send(res, 400, { error: "write why, then Decline" });
          if (landing) return send(res, 409, { error: "a landing is already running" });
          // taken before anything is awaited, so Land and Decline on a card never run at once
          const id = `${k.task}/${k.card}`; landing = id;
          let bg = false;
          try {
            await first;
            const t = (await tasks()).find((x) => x.id === k.task), c = t?.cards.find((x) => x.id === k.card);
            if (!c) return send(res, 404, { error: "no such card in an open task" });
            if (!columns(t, { terms: await terms(), prs: facts, waits: clock, declined, asks: await openAsks() }).needs.some((x) => x.id === c.id && x.col === "land"))
              return send(res, 409, { error: "this card's PR is not one only you may land; its lead or its CI has it" });
            const opts = { exec: (cmd, args) => run(cmd, args, env), hook, cwd: home };
            if (b.action === "decline") {
              const out = await landCard(t, c, facts[c.pr], { ...opts, hold: text });
              // the card now waits on its session to act on the reason, until its PR gets a new head
              // through the file's adds, like the desk's: a pass running now overwrites its own copy of the Declines, not the file
              if (out.ok) { const d = { pr: c.pr, head: facts[c.pr].head, reason: text, at: new Date().toISOString() }; declined[id] = d; await edit((f) => ({ ...f, adds: { ...f.adds, [id]: d } })); }
              return send(res, out.ok ? 200 : 409, out.ok ? { ok: true, msg: out.msg } : { error: out.msg });
            }
            bg = true; landLast = null; landCache = null;
            landCard(t, c, facts[c.pr], opts).catch((e) => ({ ok: false, msg: `not landed: ${e?.message ?? e}` }))
              .then((out) => { landLast = { id, title: c.title, ok: out.ok, msg: out.msg, at: Date.now() }; landing = null; landCache = null; delete prRead[c.pr]; watch(); });
            return send(res, 202, { ok: true, msg: "landing" });
          } finally { if (!bg) landing = null; }
        }
        if (!b || typeof b.id !== "string" || !b.id) return send(res, 400, { error: "the phone cannot do that" });
        if (landing) return send(res, 409, { error: "a landing is already running" });
        landing = b.id; landCache = null;
        let bg = false;
        try {
          const { asks, views } = await readLand(), a = asks.find((x) => x.id === b.id);
          if (!a) return send(res, 404, { error: "no such landing ask; it may have landed or closed" });
          if (b.action === "decline") {
            const text = String(b.text ?? "").trim();
            if (!text) return send(res, 400, { error: "write why, then Decline" });
            if (a.state !== "waiting") return send(res, 409, { error: "already answered; the ask cannot be held from here" });
            const r = await run("work", ["ask", "answer", a.id, "--key", "b", "--by", "owner", "--via", "screen", "--note", text], env);
            return send(res, r.code === 0 ? 200 : 409, r.code === 0 ? { ok: true, msg: "held" } : { error: r.stderr.trim().split("\n").pop() || "the ask did not record it" });
          }
          if (b.action !== "land") return send(res, 400, { error: "the phone cannot do that" });
          const v = landView(a, views), stop = v.prs.find((p) => !["ready", "failed", "landed", "held"].includes(p.status));
          if (!v.landable) return send(res, 409, { error: stop ? `${stop.ref}: ${stop.why}` : "nothing left to land" });
          bg = true; landLast = null;
          land(a, views, { exec: (cmd, args) => run(cmd, args, env), hook, cwd: home })
            .catch((e) => ({ ok: false, msg: `not landed: ${e?.message ?? e}` }))
            .then(async (out) => { if (out.record) await waitRecord(a, out.record).catch(() => {});
              landLast = { id: a.id, title: a.title, ok: out.ok, msg: out.msg, at: Date.now() }; landing = null; landCache = null; });
          return send(res, 202, { ok: true, msg: "landing" });
        } finally { if (!bg) { landing = null; landCache = null; } }
      }
      if (req.method === "GET" && url.pathname === "/file") {
        const p = url.searchParams.get("p") ?? "", real = safeFile(p.startsWith("~/") ? join(home, p.slice(2)) : p, roots);
        if (!real) return send(res, 404, { error: "not a file the board can show" });
        const size = statSync(real).size, type = TYPES[extname(real).toLowerCase()] ?? "application/octet-stream";
        const m = String(req.headers.range ?? "").match(/^bytes=(\d*)-(\d*)$/);
        if (m && (m[1] || m[2])) { // Safari plays video only with byte ranges
          const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2])), to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
          if (from > to || from >= size) { res.writeHead(416, { "content-range": `bytes */${size}` }); return res.end(); }
          res.writeHead(206, { "content-type": type, "content-security-policy": "sandbox", "content-range": `bytes ${from}-${to}/${size}`, "accept-ranges": "bytes", "content-length": to - from + 1 });
          return pipeline(createReadStream(real, { start: from, end: to }), res, () => {});
        }
        // sandboxed: an HTML or SVG file from the workspace must not run script as the board
        res.writeHead(200, { "content-type": type, "content-security-policy": "sandbox", "accept-ranges": "bytes", "content-length": size });
        return pipeline(createReadStream(real), res, () => {});
      }
      send(res, 404, { error: "not found" });
    } catch (e) { if (res.headersSent) res.destroy(); else send(res, 500, { error: String(e?.message ?? e) }); }
  });
  await new Promise((r) => srv.listen(port, host, r));
  // this server always runs, so it keeps the asks moving: an answer a busy terminal refused is sent again, ended asks archived
  // a tick can take minutes (closed-cards refresh reads GitHub), so it may run until just before the next one;
  // its failures go to this server's log, as each step's first error line
  run("work", ["ask", "tick"], env, Math.max(tickMs - 10_000, 1_000)); // at start too: a restart never delays it by a whole interval
  const tick = setInterval(async () => { const r = await run("work", ["ask", "tick"], env, Math.max(tickMs - 10_000, 1_000)); if (r.code || r.stderr.trim()) console.error(`ask tick (exit ${r.code}): ${r.stderr.trim()}`); }, tickMs);
  const watching = setInterval(watch, watchMs);
  srv.on("close", () => { clearInterval(tick); clearInterval(watching); });
  srv.watch = watch;
  return srv;
}

// realpath: launchd starts this through the ~/.config symlink
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "set-pass") {
    const pass = readFileSync(0, "utf8").trim(); if (pass.length < 12) { console.error("use at least 12 characters"); process.exit(2); }
    const f = join(homedir(), ".config", "task-board-web", "pass.hash"); mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, hashPass(pass) + "\n", { mode: 0o600 }); console.log(`stored a hash in ${f}`);
  } else {
    const srv = await start({ host: process.env.TB_HOST, port: Number(process.env.TB_PORT) || undefined,
      allow: process.env.TB_ALLOW ? process.env.TB_ALLOW.split(",") : undefined });
    console.log(`task board phone page on ${JSON.stringify(srv.address())}`);
  }
}
