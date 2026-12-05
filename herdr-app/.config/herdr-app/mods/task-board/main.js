// Task board (kuchbhi#1410): one board, one task at a time. The task list on the left; selecting a task shows its cards in
// Queued / Working / Needs you / Done. A card's column comes from facts (lib.js column), never from an agent's report.
// Reads `work task ls` every 4s, each linked PR's state at most every 60s, each card's last Claude message at most every 20s,
// and the web server's clock file (kuchbhi#1474: PR checks, who may land, since/told per waiting card) every 4s.
// Writes only through `work task …` and `work ask …`. The web server, which always runs, sends the lead's wakes; while its clock
// file is older than 2 minutes the desk says so and keeps the clock and sends the wakes itself (lib.js boardClock, as the server does).
// Opened as a tab; it gives each lead a tab of its own (leads run without a pane otherwise). The toggle key opens this mod as a tiny overlay that only switches tabs (toggleTab), then closes. The zaksha-board mod is separate and untouched.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, run, terminals, spaces, panes, focused, shared, setShared, props, closeOverlay, openOverlay, nextCommand, notify, theme, home } from "herdr";
import { presenceOf, withOwner, leadArgs, ownerItems, capLine, awaySummary, untilOptions, guessChip, checkItems, declineArgs, fileAddArgs, boardClock, markTold, wakeBackoff, clockStale, deskPrs, checksState, runRef, runDue, runRecord, COLUMNS, COL_TEXT, columns, taskBadge, lastActivity, whyText, logPath, cliArgv, stuckStatus, toggleTab, leadsToKeep, ago, gateLinks, headline, newlyWaiting, nextLeads, leadState, lastAnswer, mcpProblems, gateCommands, stuckEpics, epicSubs, EPICS_QUERY, fullText, keyAction, moveSel, findSel, keyMark, closedTasks, decisionLines, landView, land, leadOverview, bodyParts, parkedLive, askKind, KIND_LABEL, landFor, answerParts, askExpired, clickSel, orphanLands, questionsLeft, answerArgs, waitLine, landCard } from "./lib.js";

const MONO = "JetBrains Mono", SANS = "Geist";
const POLL_MS = 4000, WHY_MS = 20_000, MCP_MS = 120_000, LAND_MS = 30_000;
// the global landing hook (Claude's PreToolUse hook in ~/.claude/settings.json); Land asks it before every PR
const LAND_HOOK = "workspace/vasu/homelab/scripts/claude-global/merge-green.sh";
const sans = (size, color, text) => div().font_family(SANS).text_size(size).text_color(color).child(text);
const mono = (size, color, text) => div().font_family(MONO).text_size(size).text_color(color).child(text);
const FROM_KEY = "task-board.from", FOCUS_KEY = "task-board.focus", PARKED_KEY = "task-board.parked";
const STATUS_ASK = "Status? Reply in at most 3 short lines: what is done, what you are doing, what is next.";
const task = (args) => { const [cmd, argv] = cliArgv(args); return exec(cmd, argv); };
const askCmd = (args) => exec("work", ["ask", ...args]);
const lastLine = (r) => String(r?.stderr ?? "").trim().split("\n").pop();

export default class TaskBoard extends View {
  init(_props, cx) {
    if (props()?.help) { this.helpView = true; this.h = cx.focus_handle(); cx.timer.after(30, () => this.h.focus()); return; }
    if (props()?.overlay) {
      this.opener = true;
      const r = toggleTab({ spaces: spaces(), panes: panes(), focused: focused(), from: shared(FROM_KEY) ?? null, mod: "task-board" });
      setShared(FROM_KEY, r.from);
      for (const s of r.steps) run(...s);
      // the board takes the keyboard when it is shown (the key toggled to it, not away from it)
      if (!r.steps.some((s) => s[0] === "tab.select" && s[1].id === r.from?.tab)) setShared(FOCUS_KEY, Date.now());
      closeOverlay(props().overlay);
      return;
    }
    this.tasks = []; this.sel = null; this.prs = {}; this.why = {}; this.flash = ""; this.reply = null; this.err = "";
    this.newTask = InputState.new({ placeholder: "Ask or start something, then ↵" });
    this.newTask.on("submit", (_e, c) => this.start(c));
    try { this.parked = JSON.parse(localStorage.getItem(PARKED_KEY) ?? "null"); } catch { this.parked = null; }
    this.answer = InputState.new({ placeholder: "Type, then ↵" });
    // the lead's reply box is always open: Enter answers its open question, else sends it a message
    this.leadInput = InputState.new({ placeholder: "Tell the lead, then ↵" });
    this.leadInput.on("submit", (_e, c) => {
      const text = this.leadInput.value().trim(), tk = this.tasks.find((x) => x.id === this.sel); if (!text || !tk) return;
      this.leadInput.set_value("");
      const lg = tk.lead?.gate;
      this.act(lg?.kind === "question" ? answerArgs(tk.id, "lead", lg, text) : ["send", tk.id, "lead", text], "sent to the lead", c);
    });
    this.answer.on("submit", (_e, c) => this.send(c));
    this.h = cx.focus_handle(); this.selId = null; this.focusSeen = null;
    this.poll(cx);
    cx.timer.every(POLL_MS, (c) => this.poll(c));
    // `task-board.help` (a command, so keys.json or `herdr-app do` can open it too) shows the key popup
    // touching c ends this loop once a reload replaces this build; "focus" comes when you move onto the board or a popup over it closes
    cx.spawn(async (c) => { for (;;) { const cmd = await nextCommand(); c.notify(); if (cmd === "focus") this.h.focus(); else if (cmd === "help" && this.shown()) this.openHelp(); } });
    // the toggle key asks the board for the keyboard through a shared value; focus() is not allowed while rendering
    cx.timer.every(150, () => {
      const ask = shared(FOCUS_KEY);
      if (ask && ask !== this.focusSeen && Date.now() - ask < 3000 && this.shown()) { this.focusSeen = ask; this.h.focus(); } // a fresh ask, on the copy you see
    });
  }

  async poll(cx) {
    this.readClosed(cx);
    const r = await task(["ls"]);
    if (r?.code !== 0) { this.err = String(r?.stderr ?? "").trim().split("\n").pop() || "work task ls failed"; return cx.notify(); }
    try { const all = JSON.parse(r.stdout); this.stopped = all.filter((t) => t.state === "stopped"); this.closed = closedTasks([...(this.archive ?? []), ...this.stopped]);
      if (this.sel && all.every((t) => t.id !== this.sel || t.state !== "open") && !this.closed.some((t) => t.id === this.sel)) this.closedAt = 0; // just closed: read the archive now
      this.tasks = all.filter((t) => t.state === "open").sort((a, b) => String(b.created).localeCompare(String(a.created))); this.err = "";
      if (this.parked && !parkedLive(this.parked, this.tasks, this.board?.items)) this.setParked(null); }
    catch { this.err = "work task ls: not JSON"; }
    if (!this.tasks.some((t) => t.id === this.sel) && !(this.closed ?? []).some((t) => t.id === this.sel)) this.pickTask(this.tasks[0]?.id ?? null);
    // a close that failed is tried again after 10 minutes, and its error shows
    const terms = this.terms(), tried = (this.expiring ??= {});
    for (const x of this.tasks.filter((x) => askExpired(x, Date.now(), terms[x.lead?.terminal]) && Date.now() - (tried[x.id] ?? 0) > 600_000)) {
      tried[x.id] = Date.now();
      task(["close", x.id]).then((r) => { if (r?.code !== 0) this.err = `could not close the ask ${x.id}: ${String(r?.stderr ?? "").trim()}`; });
    }
    this.keepLeads();
    this.tellWaiting();
    this.makeBoxes();
    this.readMcp(cx);
    this.readLand(cx);
    await Promise.all([this.readPrs(), this.readWhy(), this.readWaits(), this.readRuns()]);
    this.keepClock();
    cx.notify();
  }

  // archived tasks, read at most once a minute from the task folder's archive
  readClosed(cx) {
    if (this.closedBusy || Date.now() - (this.closedAt ?? 0) < 60_000) return;
    this.closedBusy = true; this.closedAt = Date.now();
    exec("sh", ["-c", 'cat "$1"/archive/*.json 2>/dev/null | jq -s . 2>/dev/null || echo "[]"', "sh", `${home()}/handoffs/tasks`])
      .then((r) => { try { this.archive = JSON.parse(r.stdout); this.closed = closedTasks([...this.archive, ...(this.stopped ?? [])]); } catch {} this.closedBusy = false; cx.notify(); })
      .catch(() => { this.closedBusy = false; });
  }

  // a new task in view: nothing selected, and the lead's draft (typed for the old task) is cleared
  pickTask(id) {
    if (id === this.sel) return;
    this.sel = id; this.selId = null; this.reply = null; this.leadInput?.set_value("");
  }

  // a lead runs without a pane, so it shows nowhere; give it a tab named after its task, and keep the tab you are on
  keepLeads() {
    this.kept ??= new Set(); this.naming ??= {};
    for (const k of leadsToKeep(this.tasks, this.terms(), panes(), this.kept)) {
      this.kept.add(k.terminal); this.naming[k.terminal] = this.tasks.find((t) => t.id === k.task)?.line ?? k.task;
      // terminal.keep finishes in the background, so the tab you were on is restored once the new tab exists
      (this.back ??= {})[k.terminal] = focused()?.tab ?? null;
      run("terminal.keep", { terminal: k.terminal, place: "tab" });
    }
    for (const [terminal, line] of Object.entries(this.naming)) {
      const pane = panes().find((p) => p.terminal === terminal);
      if (!pane) continue;
      run("tab.rename", { id: pane.tab, name: `Lead: ${line.slice(0, 28)}` });
      if (this.back?.[terminal] && focused()?.tab === pane.tab) run("tab.select", { id: this.back[terminal] });
      delete this.naming[terminal]; delete this.back?.[terminal];
    }
  }

  // a gate that opens posts a notification, so nobody has to watch the board; the first look after a start posts none
  tellWaiting() {
    const now = {}, gates = {};
    for (const t of this.tasks) for (const [id, x] of [["lead", t.lead], ...t.cards.map((c) => [c.id, c])])
      if (x?.gate) { now[`${t.id}/${id}`] = x.gate.at; gates[`${t.id}/${id}`] = { task: t, gate: x.gate }; }
    for (const k of newlyWaiting(this.seenGates ?? null, now)) {
      const { task: t, gate } = gates[k], boardTab = panes().find((p) => p.mod === "task-board")?.tab;
      notify({ title: `Needs you: ${t.line.slice(0, 48)}`, body: headline(gate.text), level: "warning", action: boardTab ? { name: "tab.select", args: { id: boardTab } } : undefined });
    }
    this.seenGates = now;
  }

  // a waiting card's own reply box: Enter asks (or answers a question); Approve and Decline send what is typed as their note
  // made in the poll, because input state cannot be made during render
  makeBoxes() {
    const inputs = (this.inputs ??= {}), ctx = (this.ctx ??= {});
    for (const t of this.tasks) for (const [id, x] of [["lead", t.lead], ...t.cards.map((c) => [c.id, c])]) {
      const key = `${t.id}/${id}`, q = x?.gate?.kind === "question";
      if (!x?.gate) continue;
      const old = ctx[key];
      ctx[key] = { task: t.id, card: id, question: q, at: x.gate.at, gate: x.gate };
      // a replaced gate gets an empty box; a new kind gets a new box, for its own placeholder
      if (inputs[key] && old?.at !== x.gate.at) { if (old?.question === q) inputs[key].set_value(""); else delete inputs[key]; }
      if (inputs[key]) continue;
      inputs[key] = InputState.new({ placeholder: questionsLeft(x.gate) ? "Something else, then ↵" : q ? "Your answer, then ↵" : x.gate.kind === "answer" ? "Ask more or redirect, then ↵" : "Ask (↵), or a note for Approve / Decline" });
      inputs[key].on("submit", (_e, cx) => {
        const text = inputs[key].value().trim(), c = ctx[key]; if (!text) return;
        inputs[key].set_value("");
        this.act(c.question ? answerArgs(c.task, c.card, c.gate, text) : ["send", c.task, c.card, text], `sent to ${c.card}`, cx);
      });
    }
  }

  decide(key, verb, tk, c, g, cx) {
    const input = this.inputs?.[key], note = input?.value().trim() ?? "";
    if (verb === "decline" && !note) { this.flash = "Type why in the box, then Decline"; input?.focus(); return; }
    input?.set_value("");
    this.act([verb, tk.id, c.id, "--at", g.at, ...(note ? [note] : [])], verb === "approve" && g.kind === "finish" ? "finish line agreed" : `${verb}d ${c.id}`, cx);
  }

  // MCP servers the task's folder uses (db, vault, aws-mcp…) that are down: `claude mcp list` there, every 2 min, one at a time
  readMcp(cx) {
    const m = (this.mcp ??= {}), now = Date.now();
    for (const cwd of new Set(this.tasks.map((t) => t.cwd))) {
      if (m[cwd]?.busy || now - (m[cwd]?.at ?? 0) < MCP_MS) continue;
      m[cwd] = { ...m[cwd], busy: true, at: now };
      exec("claude", ["mcp", "list"], { cwd, timeout: 60000 }).then((r) => {
        m[cwd] = { at: Date.now(), problems: r?.code === 0 ? mcpProblems(r.stdout) : m[cwd]?.problems ?? [] };
        cx.notify();
      }).catch(() => { m[cwd] = { at: Date.now(), problems: m[cwd]?.problems ?? [] }; });
    }
  }

  // only the PRs of open cards the fresh clock file does not have (lib.js deskPrs), at most once a minute each
  async readPrs() {
    const now = Date.now(), { read } = deskPrs(this.tasks, this.prs, this.waits, this.fresh(), now);
    await Promise.all(read.map(async (u) => {
      const r = await exec("gh", ["pr", "view", u, "--json", "state,headRefOid,statusCheckRollup"]).catch(() => null);
      let v = null; try { if (r?.code === 0) v = JSON.parse(r.stdout); } catch {}
      this.prs[u] = v?.state ? { state: v.state, at: now, f: { state: v.state, head: v.headRefOid, ...checksState(v.statusCheckRollup) } } : { ...this.prs[u], at: now };
    }));
  }

  fresh() { return !clockStale(this.waits, Date.now()); }

  // the runs cards are kept open for (task card wait): from the fresh clock file, else read here once a minute (a finished one once)
  async readRuns() {
    if (this.fresh()) return;
    const now = Date.now(), own = (this.runs ??= {});
    const due = this.tasks.flatMap((t) => t.cards).filter((c) => c.wait?.url && c.state !== "done" && c.state !== "parked" && runDue(own[c.wait.url], c.wait, now)).map((c) => c.wait.url);
    await Promise.all([...new Set(due)].map(async (u) => {
      const ref = runRef(u), r = ref && await exec("gh", ["run", "view", ref.id, "-R", ref.repo, "--json", "status,conclusion"]).catch(() => null);
      let v = null; try { if (r?.code === 0) v = JSON.parse(r.stdout); } catch {}
      own[u] = runRecord(own[u], v, now);
    }));
  }
  // a read from before a card's wait (a rerun set again) is no answer for it
  runStates() {
    if (this.fresh()) return this.waits?.runs ?? {};
    const own = this.runs ?? {};
    return Object.fromEntries(this.tasks.flatMap((t) => t.cards).filter((c) => c.wait?.url && own[c.wait.url]?.f && own[c.wait.url].at >= Date.parse(c.wait.at))
      .map((c) => [c.wait.url, own[c.wait.url].f]));
  }

  // the web server is not running (its clock file is stale): the desk keeps the clock from where the file left it and sends the
  // lead's wakes, each failed one after its backoff; once the file is fresh again, the server's clock is the only one
  keepClock() {
    if (this.fresh()) {
      // the server is back: what this desk told goes to it, so the lead is not told again
      const told = Object.fromEntries(Object.entries(this.own?.clock ?? {}).filter(([, e]) => e.told));
      if (Object.keys(told).length) exec(...fileAddArgs(`${home()}/handoffs/tasks/.waiting.json`, "toldAdds", told)).catch(() => null);
      this.own = null; return;
    }
    const at = new Date().toISOString(), own = (this.own ??= { clock: this.waits?.clock ?? {}, cols: this.waits?.cols ?? null, failed: {} });
    const r = boardClock({ tasks: this.tasks, terms: this.terms(), prs: this.prStates(), prev: own.clock, prevCols: own.cols, declined: this.declined(), asks: this.land ?? [], runs: this.runStates(), at });
    own.clock = r.clock; own.cols = r.cols;
    for (const w of r.wake) {
      if (own.failed[w.task]?.next > Date.now() || own.sending?.[w.task]) continue;
      (own.sending ??= {})[w.task] = true;
      task(["send", w.task, "lead", withOwner(w.text, this.pres())]).then((x) => {
        own.sending[w.task] = false;
        if (x?.code === 0) { markTold(own.clock, w.keys.filter((k) => own.clock[k]), at); delete own.failed[w.task]; return; }
        const n = (own.failed[w.task]?.n ?? 0) + 1; own.failed[w.task] = { n, next: Date.now() + wakeBackoff(n) };
      });
    }
  }

  declined() { return { ...this.waits?.declined, ...this.waits?.adds }; }
  // PRs of approved asks waiting on the lead's review record, and the clock that times them (the web server's file)
  records() { return { ...this.waits?.records, ...this.waits?.recordAdds }; }
  lv(a) { return landView(a, this.landViews ?? {}, { records: this.records(), clock: (this.own ?? this.waits)?.clock ?? {} }); }

  // the web server's clock file (kuchbhi#1474); a missing or broken file leaves the last read
  async readWaits() {
    const [r, p] = await Promise.all([`${home()}/handoffs/tasks/.waiting.json`, `${home()}/handoffs/tasks/.presence.json`].map((f) => exec("cat", [f]).catch(() => null)));
    try { if (r?.code === 0) this.waits = JSON.parse(r.stdout); } catch {}
    // the owner's mode (kuchbhi#1518): no file is Available; its end time is checked on every read (pres())
    try { this.presFile = p?.code === 0 ? JSON.parse(p.stdout) : null; } catch {}
  }
  pres() { return presenceOf(this.presFile, Date.now()); }

  // the pill's menu: Available, or Away with an optional end time; task presence writes the one file
  setPresence(cx, mode, until) {
    this.presMenu = false; this.flash = "…";
    task(["presence", "set", mode, ...(until ? ["--until", until] : [])]).then((r) => {
      this.flash = r?.code === 0 ? `you are ${mode}` : `not set: ${lastLine(r)}`; this.readWaits().then(() => cx.notify());
    });
  }

  // the pill: a green dot for Available, an amber one for Away, and the end time when one is set
  pill(t) {
    const p = this.pres(), hm = p.until ? new Date(p.until).toTimeString().slice(0, 5) : "";
    return h_flex().id("pres").flex_none().gap(5).items_center().px(8).py(2).rounded(10).border_1().border_color(t.border).cursor_pointer()
      .on_click((_e, cx) => { cx.stop_propagation(); this.presMenu = !this.presMenu; cx.notify(); })
      .child(div().size(9).rounded(5).bg(p.mode === "away" ? t.accent : t.working)).when(!!hm, (e) => e.child(mono(11, t.accent, hm))).child(sans(10, t.dim, "▾"));
  }

  presMenuView(t) {
    const p = this.pres(), row = (id, label, on, sel) => div().id(id).px(6).py(4).rounded(5).text_size(12).text_color(t.foreground).cursor_pointer()
      .when(sel, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); on(cx); cx.notify(); }).child(label);
    return v_flex().id("pres:menu").mx(10).mb(8).p(6).gap(1).rounded(8).border_1().border_color(t.border).bg(t.background)
      .child(row("pres:av", `Available${p.mode === "available" ? " ✓" : ""}`, (cx) => this.setPresence(cx, "available"), p.mode === "available"))
      .child(row("pres:aw", `Away${p.mode === "away" ? " ✓" : ""}`, (cx) => this.setPresence(cx, "away"), p.mode === "away"))
      .child(div().my(4).border_t(1).border_color(t.border)).child(sans(11, t.dim, "Until (optional)").px(6))
      .children(untilOptions(Date.now()).map((o, i) => row(`pres:u${i}`, o.label, (cx) => this.setPresence(cx, "away", o.until), false)));
  }

  // Land or Decline (hold: the owner's reason) on a card only the owner may land: lib.js landCard, the same chain as a landing ask
  async landOwner(tk, c, cx, hold = null) {
    if (this.landing) return;
    this.landing = `${tk.id}/${c.id}`; this.flash = `${hold ? "holding" : "landing"}: ${c.title}`; cx.notify();
    try {
      const f = this.prStates()[c.pr], out = await landCard(tk, c, f, { exec, hook: `${home()}/${LAND_HOOK}`, cwd: home(), hold, say: (msg) => { this.flash = msg; cx.notify(); } });
      this.flash = out.msg;
      // a Decline goes in the clock file, where the web server keeps it until the PR gets a new head
      if (hold && out.ok) {
        const d = { pr: c.pr, head: f.head, reason: hold.slice(0, 4000), at: new Date().toISOString() };
        const r = await exec(...declineArgs(`${home()}/handoffs/tasks/.waiting.json`, `${tk.id}/${c.id}`, d)).catch(() => null);
        if (r?.code === 0) (this.waits ??= {}).adds = { ...this.waits.adds, [`${tk.id}/${c.id}`]: d };
        else this.flash = `held, but the board did not record it: ${lastLine(r)}`;
      }
    } finally { this.landing = null; this.landViews = {}; this.landAt = 0; this.readLand(cx); cx.notify(); }
  }

  // Ready to land: the owner-only landing asks, and each of their PRs on GitHub, every 30s (at once after an action)
  readLand(cx) {
    if (this.landBusy || this.landing || Date.now() - (this.landAt ?? 0) < LAND_MS) return;
    this.landBusy = true; this.landAt = Date.now();
    askCmd(["open", "--kind", "merge"]).then(async (r) => {
      let asks = null; try { asks = JSON.parse(r.stdout); } catch {}
      if (r?.code !== 0 || !Array.isArray(asks)) { this.landErr = lastLine(r) || "work ask open failed"; return; }
      const views = {};
      await Promise.all([...new Set(asks.flatMap((a) => a.prs.map((p) => `${p.repo}#${p.pr}`)))].map(async (ref) => {
        const [repo, n] = ref.split("#"), v = await exec("gh", ["pr", "view", n, "-R", repo, "--json", "state,headRefOid,statusCheckRollup"]).catch(() => null);
        try { if (v?.code === 0) views[ref] = JSON.parse(v.stdout); } catch {}
      }));
      // a new ask posts a notification, like a new gate; the first read after a start posts none
      const now = Object.fromEntries(asks.map((a) => [a.id, a.ts])), boardTab = panes().find((p) => p.mod === "task-board")?.tab;
      for (const id of newlyWaiting(this.seenLand ?? null, now)) {
        const a = asks.find((x) => x.id === id);
        notify({ title: "Ready to land", body: a.title, level: "warning", action: boardTab ? { name: "tab.select", args: { id: boardTab } } : undefined });
      }
      this.seenLand = now; this.land = asks; this.landViews = views; this.landErr = "";
    }).catch((e) => { this.landErr = `work ask open did not run: ${e}`; }).finally(() => { this.landBusy = false; cx.notify(); });
  }

  // Land (lib.js land): the first refusal or failure stops the chain and shows on the card; the ask stays, so Land tries again
  async landAsk(a, cx) {
    if (this.landing) return;
    this.landing = a.id; this.flash = `landing: ${a.title}`; cx.notify();
    try {
      const out = await land(a, this.landViews ?? {}, { exec, hook: `${home()}/${LAND_HOOK}`, cwd: home(), say: (msg) => { this.flash = msg; cx.notify(); } });
      // only the lead's review record is missing: the web server tells the lead and lands it once the record exists
      if (out.record) {
        const r = { ask: a.id, repo: out.record.repo, pr: out.record.pr, head: out.record.head, at: new Date().toISOString() };
        const x = await exec(...fileAddArgs(`${home()}/handoffs/tasks/.waiting.json`, "recordAdds", { [out.record.ref]: r })).catch(() => null);
        if (x?.code === 0) (this.waits ??= {}).recordAdds = { ...this.waits.recordAdds, [out.record.ref]: r };
        else this.flash = `${out.record.ref} waits on the lead's review record, but the board did not record it: ${lastLine(x)}`;
      }
    } finally {
      // forget what GitHub showed before the landing, so no Land button shows on old data until the next read
      this.landing = null; this.landViews = {}; this.landAt = 0; this.readLand(cx);
    }
  }

  // Decline: Hold, with the reason typed in the reply box
  declineLand(a, where) { this.reply = { land: a.id, title: a.title, where }; this.answer.focus(); }

  // a kind badge: what a Needs-you card asks of the owner (kuchbhi#1451)
  kindBadge(t, kind, extra = "") {
    const ink = { land: t.working, command: t.blocked, stuck: t.blocked, question: t.accent, check: t.working }[kind] ?? t.muted;
    return h_flex().flex_none().px(5).rounded(4).border_1().border_color(ink).child(mono(10, ink, `${KIND_LABEL[kind]}${extra}`).font_semibold());
  }

  // one landing ask, in the Ready to land strip (where "strip") or in its task's Needs you (where "needs")
  landCard(t, a, v, where) {
    const id = `${where}:land:${a.id}`;
    return v_flex().id(id).w_full().flex_none().p(8).gap(4).rounded(7).border_1().border_color(v.landable ? t.working : v.record && !v.stuck ? t.border : t.blocked).bg(t.raised)
      .on_click((_e, cx) => cx.stop_propagation())
      .when(where === "needs", (e) => e.child(h_flex().child(v.stuck ? this.kindBadge(t, "stuck") : this.kindBadge(t, "land", v.prs.length > 1 ? ` · ${v.prs.length} PRs` : ""))))
      .child(h_flex().w_full().gap(8).child(sans(12, t.foreground, v.title).font_semibold().flex_1().min_w(0).truncate()).child(mono(10, t.dim, ago(v.ts, Date.now())).flex_none()))
      .when(!!v.why, (e) => e.child(sans(11, t.muted, `Why you: ${v.why}`).w_full().truncate()))
      .children(v.prs.map((p) => h_flex().w_full().gap(6).child(mono(10, { ready: t.working, landed: t.dim, held: t.dim, moved: t.accent }[p.status] ?? t.blocked, p.ref).flex_none()).child(sans(11, t.muted, p.why).flex_1().min_w(0).truncate())))
      .when(v.after.length > 0, (e) => e.child(sans(11, t.dim, `After landing: ${v.after.join("; ")}`).w_full().truncate()))
      .child(h_flex().w_full().flex_wrap().gap(4)
        .when(v.landable, (e) => e.child(this.btn(t, `${id}:go`, this.landing === a.id ? "Landing…" : "Land", (cx) => this.landAsk(a, cx), true)))
        .when(a.state === "waiting", (e) => e.child(this.btn(t, `${id}:no`, "Decline", () => this.declineLand(a, where))))
        .children(v.prs.filter((p) => p.status !== "landed").map((p) => this.btn(t, `${id}:pr${p.pr}`, `↗ ${p.ref}`, () => exec("open", [p.url])))))
      .when(this.reply?.land === a.id && this.reply?.where === where, (e) => e.child(sans(11, t.accent, "Why hold it? Type, then ↵")).child(this.replyBox(t)));
  }

  // a card's open guesses, one check in Needs you (kuchbhi#1546): Confirm all, or Change with a reply; both go to the lead
  checkCard(t, tk, x) {
    const id = `check:${tk.id}/${x.id}`, n = x.guesses.length, when = (iso) => new Date(iso).toTimeString().slice(0, 5);
    return v_flex().id(id).w_full().flex_none().p(8).gap(4).rounded(7).border_1().border_color(t.border).bg(t.raised)
      .on_click((_e, cx) => cx.stop_propagation())
      .child(h_flex().child(this.kindBadge(t, "check", ` · ${n} guess${n > 1 ? "es" : ""}`)))
      .child(sans(12, t.foreground, x.title).font_semibold().w_full())
      .child(mono(10, t.dim, [x.id, x.state, x.issue].filter(Boolean).join(" · ")).w_full().truncate())
      .when(!!x.note, (e) => e.child(sans(11, t.muted, x.note).w_full()))
      .children(x.guesses.map((g) => sans(12, t.foreground, `${g.n}. ${g.text} · ${when(g.at)}`).w_full()))
      .child(h_flex().w_full().flex_wrap().gap(4)
        .child(this.btn(t, `${id}:ok`, n > 1 ? "Confirm all" : "Confirm", (cx) => this.act(["card", "check", tk.id, x.id, "ok", "--upto", x.upto], `confirmed ${x.id}; the lead is told`, cx), true))
        .child(this.btn(t, `${id}:ch`, "Change…", () => { this.reply = { task: tk.id, card: x.id, check: true, upto: x.upto }; this.answer.focus(); }))
        .when(!!x.pr, (e) => e.child(this.btn(t, `${id}:pr`, `↗ #${String(x.pr).split("/").pop()}`, () => exec("open", [x.pr])))))
      .when(this.reply?.check && this.reply?.task === tk.id && this.reply?.card === x.id, (e) => e.child(sans(11, t.accent, "Your change, to the lead (name a guess by its number). Type, then ↵")).child(this.replyBox(t)));
  }

  landStrip(t) {
    // each landing sits in its task's Needs you; this strip keeps only asks no open task names, so none is lost
    const views = orphanLands(this.tasks, this.land ?? []).map((a) => [a, this.lv(a)]).filter(([, v]) => !v.settled), ready = views.filter(([, v]) => v.landable);
    if (!views.length && !this.landErr) return null;
    return v_flex().id("land").w_full().flex_none().px(14).py(8).gap(6).border_b(1).border_color(t.border)
      .child(h_flex().w_full().gap(8).items_center()
        .child(mono(11, t.working, `Ready to land, no task · ${views.length}`).flex_1())
        .when(ready.length > 1 && !this.landing, (e) => e.child(this.btn(t, "land:all", `Land all ${ready.length}`, async (cx) => {
          for (const [a] of ready) { await this.landAsk(a, cx); if (!/^landed/.test(this.flash)) break; } }, true))))
      .when(!!this.landErr, (e) => e.child(sans(11, t.blocked, this.landErr)))
      .children(views.map(([a, v]) => this.landCard(t, a, v, "strip")));
  }

  // each session's newest step (its words, else the tool it is running): every poll while working, else every 20s
  async readWhy() {
    const terms = this.terms(), now = Date.now(), items = this.tasks.flatMap((t) => [{ key: `${t.id}/lead`, cwd: t.cwd, ...t.lead }, ...t.cards.map((c) => ({ key: `${t.id}/${c.id}`, cwd: t.cwd, ...c }))]);
    const due = items.filter((x) => x.session && now - (this.why[x.key]?.at ?? 0) >= (terms[x.terminal]?.status === "working" || now - (this.asked?.[x.key] ?? 0) < 120_000 ? POLL_MS - 500 : WHY_MS));
    await Promise.all(due.map(async (x) => {
      // only the last few assistant lines: one tool result (a screenshot) can be bigger than any fixed tail
      const log = await exec("sh", ["-c", 'tail -c 8000000 "$1" | grep -F \'"type":"assistant"\' | tail -n 5', "sh", logPath(home(), x.cwd, x.session)]).catch(() => null);
      let text = log?.code === 0 ? lastActivity(log.stdout) : null, screen = "";
      if (!text && x.terminal) { const s = await exec("hc", ["read", x.terminal, "--lines", "15"]).catch(() => null); screen = s?.code === 0 ? String(s.stdout) : ""; }
      this.why[x.key] = { text: whyText(text, screen), full: text ? fullText(text) : whyText(null, screen), at: now };
    }));
  }

  terms() { return Object.fromEntries(terminals().map((t) => [t.address, { address: t.address, state: t.state, status: t.status }])); }
  // PR facts from the clock file win over the bare state read here; the bare state keeps Done working while the web server is down
  prStates() { return deskPrs(this.tasks, this.prs, this.waits, this.fresh()).prs; }
  groups(t) { return columns(t, { terms: this.terms(), prs: this.prStates(), waits: (this.own ?? this.waits)?.clock ?? {}, declined: this.declined(), asks: this.land ?? [], runs: this.runStates() }); }

  // back to Available: what happened in this task while the owner was away, from board facts (lib.js awaySummary), until dismissed
  summaryView(t, tk, g) {
    const p = this.pres(), la = p.last_away;
    const key = `${tk.id}@${la?.to}`;
    if (p.mode !== "available" || !la?.from || this.waits?.seen?.[key]) return div();
    const s = awaySummary(tk, g, this.liveLand(), this.waits?.away ?? null, la), when = (x) => new Date(x).toTimeString().slice(0, 5);
    if (!s.waits.length && !s.checks && !s.landed.length && !s.parked.length) return div();
    const head = (text) => sans(12, t.foreground, text).font_semibold().pt(4);
    const line = (text, ...btns) => h_flex().w_full().gap(6).items_center().child(sans(11, t.muted, text).flex_1().min_w(0)).children(btns);
    const waitBtn = (x) => x.kind === "ask" ? this.btn(t, `sum:${x.id}`, "Land", (cx) => { const a = (this.land ?? []).find((y) => y.id === x.id); if (a) this.landAsk(a, cx); }, true)
      : x.kind === "land" ? this.btn(t, `sum:${x.id}`, "Land", (cx) => { const c = tk.cards.find((y) => y.id === x.id); if (c) this.landOwner(tk, c, cx); }, true)
      : this.btn(t, `sum:${x.id}`, x.gate?.kind === "question" ? "Answer" : "Open", () => this.select(x.id === "lead" ? "@lead" : x.id));
    return v_flex().id("summary").w_full().gap(3).p(8).rounded(6).border_1().border_color(t.accent)
      .child(h_flex().w_full().child(sans(12, t.accent, `While you were away (${when(la.from)} to ${when(la.to)})`).font_semibold().flex_1())
        .child(this.btn(t, "sum:done", "Done", () => this.seen(key))))
      .when(s.waits.length > 0, (e) => e.child(head(`Waits on you (${s.waits.length})`)).children(s.waits.map((x) => line(`${x.id === "lead" ? "Lead" : x.id} · ${x.title}${x.cards?.length ? ` · ${x.cards.length} cards wait on it` : ""}`, waitBtn(x)))))
      .when(s.checks > 0, (e) => e.child(head(`Decided by the lead: ${s.checks} check${s.checks > 1 ? "s" : ""} in Needs you`)))
      .when(s.landed.length > 0, (e) => e.child(head("Landed")).child(line(s.landed.map((x) => `${x.pr ?? x.card} ${x.title}`).join(" · "))))
      .when(s.parked.length > 0, (e) => e.child(head("Parked")).children(s.parked.map((x) => line(`${x.card} · ${x.title}${x.note ? `: ${x.note}` : ""}`))));
  }

  // the new-task box starts an ask that answers first (kuchbhi#1452); Start lead and Groom pass their line and start a lead
  start(cx, given) {
    const line = (given ?? this.newTask.value()).trim(); if (!line) return;
    const ask = given === undefined ? ["--ask"] : [];
    const cwd = spaces().find((s) => s.active)?.folder ?? home();
    if (!given) this.newTask.set_value("");
    this.flash = `starting: ${line}`;
    task(["new", ...ask, "--cwd", cwd, line]).then((r) => { this.flash = r?.code === 0 ? `started ${String(r.stdout).trim()}` : `not started: ${String(r?.stderr ?? "").trim()}`; if (r?.code === 0) this.pickTask(String(r.stdout).trim()); this.poll(cx); });
    cx.notify();
  }

  // the reply box sends an answer to an open question, else a plain message to the session
  send(cx) {
    const text = this.answer.value().trim(), r = this.reply; if (!text || !r) return;
    this.answer.set_value(""); this.reply = null;
    if (r.cardLand) { const tk = this.tasks.find((x) => x.id === r.task), c = tk?.cards.find((x) => x.id === r.card); return tk && c && this.landOwner(tk, c, cx, text); }
    if (r.land) {
      this.flash = "…"; cx.notify();
      return askCmd(["answer", r.land, "--key", "b", "--by", "owner", "--via", "screen", "--note", text])
        .then((x) => { this.flash = x?.code === 0 ? `held: ${r.title}` : `failed: ${lastLine(x)}`; this.landAt = 0; this.readLand(cx); cx.notify(); });
    }
    if (r.check) return this.act(["card", "check", r.task, r.card, "change", text, "--upto", r.upto], `sent your change on ${r.card} to the lead`, cx);
    this.act([r.question ? "answer" : "send", r.task, r.card, text], `sent to ${r.card}`, cx);
  }

  // a dismissed summary stays dismissed after a reload: the clock file keeps it, and the web server carries it on
  seen(key) {
    const d = { [key]: new Date().toISOString() };
    (this.waits ??= {}).seen = { ...this.waits.seen, ...d };
    exec(...fileAddArgs(`${home()}/handoffs/tasks/.waiting.json`, "seen", d)).catch(() => null);
  }
  // the landing asks that still wait on the owner: one whose PRs all landed or are held is settled
  liveLand() { return (this.land ?? []).filter((a) => !this.lv(a).settled); }

  act(args, ok, cx) {
    this.flash = "…"; cx.notify();
    task(leadArgs(args, this.pres())).then((r) => { this.flash = r?.code === 0 ? ok : `failed: ${String(r?.stderr ?? "").trim().split("\n").pop()}`; this.poll(cx); });
  }

  // the bigger goal every card works toward: agreed, waiting for your OK, or not proposed yet
  finishLine(t, tk) {
    const proposed = tk.lead?.gate?.kind === "finish" ? tk.lead.gate.text : null, text = tk.finish || proposed, open = !!this.expanded?.[`${tk.id}/finish`];
    const label = tk.finish ? "Goal · agreed" : proposed ? "Goal · proposed, needs your OK" : "Goal · the lead proposes one";
    return v_flex().w_full().gap(2)
      .child(h_flex().w_full().gap(8).child(mono(10, tk.finish ? t.working : t.accent, label).flex_none())
        .when((text ?? "").length > 160, (e) => e.child(div().id("finish:more").text_size(11).text_color(t.accent).cursor_pointer()
          .on_click((_e, cx) => { cx.stop_propagation(); (this.expanded ??= {})[`${tk.id}/finish`] = !open; cx.notify(); }).child(open ? "Less" : "More"))))
      .when(!!text, (e) => e.child(sans(12, t.foreground, text).w_full().when(!open, (x) => x.max_h(36).overflow_hidden())));
  }

  // Next lead: read the Zaksha board, offer what to lead next; a pick fills the new-task box to edit and start
  findNext(cx) {
    this.next = { state: "loading", items: [] }; cx.notify();
    this.readBoard().then((b) => {
      const { items, subs } = b;
      try {
        this.next = items ? { state: "ready", items: nextLeads(items, this.tasks, subs), stuck: subs ? stuckEpics(items, this.tasks, subs) : [], open: false }
          : { state: "error", items: [], stuck: [], why: b.why };
      } catch (err) { this.next = { state: "error", items: [], stuck: [], why: String(err) }; }
      cx.notify();
    });
  }

  // the board's items, and each open epic's sub-issues so an epic with nothing left to do is not offered; {why} when gh failed
  readBoard() {
    return Promise.all([
      exec("gh", ["project", "item-list", "1", "--owner", "zakshahq", "-L", "1000", "--format", "json"], { timeout: 60000 }),
      exec("gh", ["api", "graphql", "-f", `query=${EPICS_QUERY}`], { timeout: 60000 }).catch(() => null),
    ]).then(([r, e]) => {
      let items; try { items = JSON.parse(r.stdout).items; } catch { return { why: String(r?.stderr ?? "").trim().split("\n").pop() || "gh project item-list failed" }; }
      let subs = null; try { subs = epicSubs(JSON.parse(e.stdout), "zakshahq/kuchbhi"); } catch {}
      return (this.board = { items, subs, at: Date.now() });
    }).catch((err) => ({ why: `gh did not run: ${err}` }));
  }

  // Next lead overview (kuchbhi#1444): what an epic holds, before the owner starts it. The cards come from a fresh board read,
  // the goal and finish line from the issue body, which may arrive later or not at all.
  openOverview(key, title, cx) {
    this.ov = { key, title, state: "loading" }; cx.notify();
    const [repo, n] = key.split("#"), mine = () => this.ov?.key === key;
    Promise.all([this.readBoard(), exec("work", ["ask", "pending", key], { timeout: 30000 }).catch(() => null)]).then(([b, a]) => {
      if (!mine()) return;
      const asks = String(a?.stdout ?? "").split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
      const o = b.items ? leadOverview(key, b.items, b.subs, { asks }) : null;
      this.ov = o ? { ...this.ov, state: "ready", o } : { ...this.ov, state: "error", why: b.why ?? "not on the board any more" };
      cx.notify();
    });
    exec("gh", ["issue", "view", n, "-R", repo, "--json", "body"], { timeout: 60000 }).catch(() => null).then((r) => {
      if (!mine()) return;
      let body = null; try { body = r?.code === 0 ? JSON.parse(r.stdout).body : null; } catch {}
      this.ov = { ...this.ov, ...bodyParts(body), bodyDone: true, bodyError: body === null }; cx.notify();
    });
  }

  setParked(p) {
    this.parked = p;
    try { if (p) localStorage.setItem(PARKED_KEY, JSON.stringify(p)); else localStorage.removeItem(PARKED_KEY); } catch {}
  }

  // Not now: the overview parks as one row on top of the task list (a newer park replaces it)
  parkOverview() { if (this.ov) this.setParked({ key: this.ov.key, title: this.ov.o?.title ?? this.ov.title }); this.ov = null; }

  overview(t) {
    const v = this.ov, o = v.o, cwd = spaces().find((s) => s.active)?.folder ?? home();
    const row = (c) => v_flex().w_full().gap(1).child(h_flex().w_full().gap(8).items_center()
        .child(mono(10, t.dim, `#${c.number}`).w(44).flex_none()).child(sans(12, t.foreground, c.title).flex_1().min_w(0).truncate())
        .when(!!c.priority, (e) => e.child(mono(10, c.priority === "P0" ? t.blocked : c.priority === "P1" ? t.working : t.dim, c.priority).flex_none())))
      .when(!!c.note, (e) => e.child(sans(11, t.muted, c.note).pl(52).w_full()));
    const label = (text, color = t.dim) => sans(11, color, text).font_semibold();
    const body = v_flex().id("ov:body").w_full().flex_1().min_h(0).overflow_y_scrollbar().px(14).py(12).gap(12)
      .child(sans(12, v.bodyError ? t.blocked : t.muted, !v.bodyDone ? "Reading the description…" : v.bodyError ? "Could not read the description" : v.goal ?? "No description").w_full())
      .when(v.state === "loading", (e) => e.child(sans(12, t.dim, "Reading the board…")))
      .when(v.state === "error", (e) => e.child(h_flex().w_full().gap(8).items_center().child(sans(12, t.blocked, `Could not read the board: ${v.why}`).flex_1())
        .child(this.btn(t, "ov:retry", "Try again", (cx) => { this.board = null; this.openOverview(v.key, v.title, cx); }))))
      .when(!!o?.partial, (e) => e.child(sans(12, t.blocked, o.partial)))
      .when(!!o?.nothing, (e) => e.child(sans(12, t.blocked, `Nothing to lead: ${o.nothing}.`)))
      .when(!!o?.waiting.length, (e) => e.child(v_flex().w_full().gap(4).p(8).rounded(6).border_1().border_color(t.accent)
        .child(label(`Waiting on you · ${o.waiting.length}`, t.accent)).children(o.waiting.map(row))))
      .children((o?.groups ?? []).map((g) => v_flex().w_full().gap(4).child(label(`${g.status} · ${g.cards.length}`)).children(g.cards.map(row))))
      .when(!!o?.epic && o.done > 0, (e) => e.child(sans(11, t.dim, `${o.done} of ${o.count} cards closed`)))
      .when(!!v.bodyDone && (!!v.finish || !!o?.epic), (e) => e.child(v_flex().w_full().gap(2).p(8).rounded(6).border_1().border_dashed().border_color(t.border)
        .child(label("Finish line")).child(sans(12, t.muted, v.finish ?? "No finish line in the epic").w_full())));
    const go = o?.nothing ? this.btn(t, "ov:groom", "Groom the board", (cx) => { this.ov = null; this.start(cx, "groom the board"); }, true)
      : this.btn(t, "ov:start", "Start lead", (cx) => { const line = o?.line ?? `${v.title} (${v.key})`; if (this.parked?.key === v.key) this.setParked(null); this.ov = null; this.start(cx, line); }, true);
    const panel = v_flex().id("ov").w(560).max_h(620).rounded(10).border_1().border_color(t.accent).bg(t.chrome).shadow_lg()
      .on_click((_e, cx) => cx.stop_propagation())
      .child(h_flex().w_full().flex_none().gap(8).items_start().px(14).py(12).border_b(1).border_color(t.border)
        .child(v_flex().flex_1().min_w(0).gap(2).child(sans(14, t.foreground, o?.title ?? v.title).font_semibold().w_full())
          .child(mono(10, t.dim, [v.key, o?.status, o?.priority, o?.epic ? `${o.count} cards` : o ? "card" : ""].filter(Boolean).join(" · "))))
        .when(!!o?.url, (e) => e.child(this.btn(t, "ov:issue", "↗ Issue", () => exec("open", [o.url]))))
        .child(this.btn(t, "ov:park", "–", () => this.parkOverview())))
      .child(body)
      .child(h_flex().w_full().flex_none().gap(8).items_center().px(14).py(10).border_t(1).border_color(t.border)
        .child(mono(10, t.dim, `Starts in ${cwd.replace(home(), "~")}`).flex_1().min_w(0).truncate())
        .child(this.btn(t, "ov:later", "Not now", () => this.parkOverview())).child(go));
    // a click outside the panel parks it, like Not now
    return h_flex().id("ov:shade").absolute().inset_0().items_center().justify_center()
      .on_click((_e, cx) => { cx.stop_propagation(); this.parkOverview(); cx.notify(); }).child(panel);
  }

  nextList(t) {
    const n = this.next;
    return v_flex().id("next").w_full().px(10).pb(8).gap(4)
      .child(h_flex().w_full().items_center().child(sans(11, t.dim, n.state === "loading" ? "Reading the board…" : n.state === "error" ? n.why : n.items.length ? "Click one to see it" : "Nothing open to lead").flex_1())
        .child(this.btn(t, "next:close", "×", () => { this.next = null; })))
      .children(n.items.map((x, i) => v_flex().id(`next:${i}`).w_full().p(6).gap(2).rounded(5).border_1().border_color(t.border).bg(t.raised).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.openOverview(x.key, x.title, cx))
        .child(sans(12, t.foreground, x.title).w_full().max_h(34).overflow_hidden())
        .child(mono(10, t.dim, [x.counts || x.status, x.priority, `#${x.number}`].filter(Boolean).join(" · ")))))
      .when(n.stuck?.length > 0, (e) => e.child(div().id("stuck:fold").text_size(11).text_color(t.accent).cursor_pointer().pt(4)
        .on_click((_e, cx) => { cx.stop_propagation(); n.open = !n.open; cx.notify(); }).child(`${n.open ? "▾" : "▸"} Nothing to lead (${n.stuck.length})`)))
      .when(!!n.open, (e) => e.children(n.stuck.map((x, i) => v_flex().id(`stuck:${i}`).w_full().p(6).gap(2).rounded(5).border_1().border_color(t.border).bg(t.raised)
          .child(sans(12, t.muted, x.title).w_full().max_h(34).overflow_hidden()).child(mono(10, t.blocked, `${x.why} · #${x.number}`))))
        .child(div().id("stuck:groom").p(6).rounded(5).border_1().border_color(t.accent).text_size(12).text_color(t.accent).cursor_pointer()
          .on_click((_e, cx) => { this.newTask.set_value("groom the board"); this.newTask.focus(); this.next = null; cx.notify(); })
          .child("↳ groom the board")));
  }

  // whether this copy is the board in the tab you are looking at
  shown() { const f = focused(); return !!f && panes().some((p) => p.mod === "task-board" && p.tab === f.tab); }

  openHelp() { openOverlay({ mod: "task-board", kind: "dialog", width: 640, height: 500, props: { help: true } }); }

  // the ? popup: every key, grouped, as key caps; ? or Esc closes it
  helpPage() {
    const t = theme(), cap = (k) => div().px(6).py(1).rounded(4).border_1().border_color(t.border).bg(t.raised).font_family(MONO).text_size(11).text_color(t.foreground).child(k);
    const row = (keys, what) => h_flex().w_full().gap(10).items_center().py(3)
      .child(h_flex().w(120).flex_none().gap(4).children(keys.map(cap))).child(sans(12, t.muted, what));
    const group = (name, rows) => v_flex().flex_1().min_w(0).gap(2).child(sans(11, t.accent, name).font_semibold().pb(4)).children(rows.map(([k, w]) => row(k, w)));
    return v_flex().size_full().p(20).gap(16).bg(t.background).text_color(t.foreground).track_focus(this.h)
      .on_key_down((e, cx) => { if (e.keystroke === "escape" || keyAction(e.keystroke) === "help") { cx.stop_propagation(); closeOverlay(props().overlay); } })
      .child(h_flex().w_full().items_center().child(sans(15, t.foreground, "Task board keys").font_semibold().flex_1()).child(sans(11, t.dim, "? or Esc closes this")))
      .child(h_flex().w_full().gap(24).items_start()
        .child(group("Move", [[["j", "k"], "down / up a column"], [["h", "l"], "left / right a column"], [["0"], "the lead"], [["[", "]"], "previous / next task"], [["Esc"], "leave a text box"]]))
        .child(group("Decide", [[["a"], "Approve (with the box's note)"], [["d"], "Decline (type why first)"], [["r"], "reply in the card's box"], [["o"], "open the card's first link"], [["L", "L"], "Land the top ready ask (press twice)"]])))
      .child(h_flex().w_full().gap(24).items_start()
        .child(group("Ask", [[["s"], "Status in 3 short lines"], [["p", "⏎"], "Peek at the terminal"], [["⌘."], "close a peek"]]))
        .child(group("Board", [[["n"], "new task"], [["N"], "Next lead"], [["f"], "fold the task list"], [["R"], "recheck MCP"]])))
      .child(sans(11, t.dim, "On the selected card, each button underlines the letter of its key."));
  }

  // a closed task: when it closed and what was decided on the lead, read-only
  closedStrip(t, tk) {
    return v_flex().w_full().gap(4).p(6).rounded(6).border_1().border_color(t.border)
      .child(mono(11, t.dim, `${tk.state === "stopped" ? "Stopped" : "Closed"}${tk.closedAt ? ` · ${tk.closedAt.replace("T", " ").slice(0, 16)}` : ""}`))
      .children(decisionLines(tk.lead).map((l) => sans(11, t.muted, l).w_full().truncate()));
  }

  // the lead: its state in yellow, its last message in full, and a reply box that stays open; folds to one line
  leadStrip(t, tk, lead, why) {
    const folded = !!this.leadFolded, full = this.why[`${tk.id}/lead`]?.full ?? why;
    const top = h_flex().w_full().gap(8).items_center()
      .child(div().id("lead:fold").text_size(11).text_color(t.working).cursor_pointer().flex_none()
        .on_click((_e, cx) => { cx.stop_propagation(); this.leadFolded = !folded; cx.notify(); }).child(folded ? "▸" : "▾"))
      .child(mono(11, t.working, `${tk.kind === "ask" ? "Ask" : "Lead"} · ${leadState(lead)}`).flex_none())
      .child(folded ? sans(11, t.muted, why).flex_1().min_w(0).truncate() : div().flex_1())
      .when(!!tk.lead?.session, (e) => e.child(this.btn(t, "lead:status", "Status", (cx) => { this.leadFolded = false; (this.asked ??= {})[`${tk.id}/lead`] = Date.now(); this.act(["send", tk.id, "lead", STATUS_ASK], "asked the lead for status", cx); })))
      .when(!!tk.lead?.terminal, (e) => e.child(this.btn(t, "lead:peek", "Peek", () => run("terminal.peek", { terminal: tk.lead.terminal }))));
    return v_flex().id("lead").w_full().gap(6).p(6).rounded(6).border_1().border_color(t.working).when(this.selId === "@lead", (e) => e.bg(t.selected)).child(top)
      .on_click((_e, cx) => { cx.stop_propagation(); this.select("@lead"); cx.notify(); })
      .when(!folded && !!full, (e) => e.child(sans(12, t.foreground, full).w_full().max_h(126).overflow_hidden()))
      .when(!folded, (e) => e.child(div().id("lead:box").w_full().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.leadInput).w_full().h(28).px(6).rounded(5).border_1().border_color(t.border).bg(t.background).text_size(12))));
  }

  // the board's keyboard: bare keys act only while the board itself has the keyboard; Esc leaves a text box
  keys(root) {
    return root.track_focus(this.h).on_key_down((e, cx) => this.key(e, cx));
  }

  key(e, cx) {
    if (!this.h.is_focused()) { if (e.keystroke === "escape") { this.h.focus(); cx.stop_propagation(); cx.notify(); } return; }
    const a = keyAction(e.keystroke); if (!a || (this.ov && a !== "escape")) return;
    cx.stop_propagation();
    const tk = this.tasks.find((x) => x.id === this.sel), i = this.tasks.indexOf(tk);
    if (a === "next-task" || a === "prev-task") { const n = this.tasks[i + (a === "next-task" ? 1 : -1)]; if (n) this.pickTask(n.id); }
    else if (a === "new") this.newTask.focus();
    else if (a === "next-lead") this.findNext(cx);
    else if (a === "fold") this.folded = !this.folded;
    else if (a === "help") this.openHelp();
    else if (a === "recheck" && tk && this.mcp?.[tk.cwd] && !this.mcp[tk.cwd].busy) { this.mcp[tk.cwd].at = 0; this.readMcp(cx); }
    else if (a === "land") {
      // a second press within 3 s lands: one stray key never lands PRs you have not looked at
      // only an ask on screen: the selected task's Needs you, then the strip of asks no task names
      const seen = [...(tk ? landFor(tk.line, this.land ?? [], Object.values(this.groups(tk)).flat()) : []), ...orphanLands(this.tasks, this.land ?? [])];
      const top = seen.find((x) => this.lv(x).landable);
      if (!top) this.flash = "nothing ready to land";
      else if (this.landArm?.id === top.id && Date.now() - this.landArm.at < 3000) { this.landArm = null; this.landAsk(top, cx); }
      else { this.landArm = { id: top.id, at: Date.now() }; this.flash = `press L again to land: ${top.title}`; }
    }
    else if (a === "escape") { if (this.ov) this.parkOverview(); else if (this.next) this.next = null; else this.selId = null; }
    else if (tk) this.cardKey(a, tk, cx);
    cx.notify();
  }

  stuckAsk(tk, c, cx) { (this.asked ??= {})[`${tk.id}/lead`] = Date.now(); this.act(["send", tk.id, "lead", stuckStatus(c)], `asked the lead about ${c.id}`, cx); }

  // a click selects like the keyboard does, and gives the board the keyboard so j/k and the action keys work at once
  select(id) { this.selId = id; this.h.focus(); }

  cardKey(a, tk, cx) {
    const g = this.groups(tk), counts = COLUMNS.map(([k]) => g[k].length);
    // the selection is a card id ("@lead" for the strip), so a card that moves between polls stays selected
    const ids = COLUMNS.map(([k]) => g[k].map((x) => x.id)), at = this.selId === "@lead" ? { col: -1, row: 0 } : findSel(ids, this.selId);
    const to = (pos) => { this.selId = pos.col === -1 ? "@lead" : ids[pos.col][pos.row]; };
    if (["down", "up", "left", "right"].includes(a)) { to(moveSel(counts, at, a)); return; }
    if (a === "lead") { this.selId = "@lead"; return; }
    if (!at) { if (!this.selId) to(moveSel(counts, null, "down")); else this.flash = "that card is gone; pick another"; return; }
    const c = at.col >= 0 ? g[COLUMNS[at.col][0]][at.row] : null, key = c ? `${tk.id}/${c.id}` : `${tk.id}/lead`;
    // a Stuck card's keys reach its lead (Peek lead), a Land card's a and d land or hold it, as its buttons do
    const who = c ? c.id : "lead", gate = c ? c.gate : tk.lead?.gate, term = c && c.col !== "stuck" ? c.terminal : tk.lead?.terminal;
    if (a === "peek" && term) run("terminal.peek", { terminal: term });
    else if (a === "approve" && c?.col === "land") this.landOwner(tk, c, cx);
    else if (a === "decline" && c?.col === "land") { this.reply = { task: tk.id, card: c.id, cardLand: true }; this.answer.focus(); }
    else if ((a === "approve" || a === "decline") && gate && gate.kind !== "question") this.decide(key, a, tk, c ?? { id: "lead" }, gate, cx);
    else if (a === "reply") {
      if (!c) { this.leadFolded = false; this.leadInput.focus(); }
      else if (gate && this.inputs?.[key]) this.inputs[key].focus();
      else if (c.session) { this.reply = { task: tk.id, card: c.id, question: false }; this.answer.focus(); }
    } else if (a === "status" && c?.col === "stuck" && tk.lead?.session) this.stuckAsk(tk, c, cx);
    else if (a === "status" && !gate && (c ? c.session : tk.lead?.session)) {
      (this.asked ??= {})[key] = Date.now(); this.act(["send", tk.id, who, STATUS_ASK], `asked ${who} for status`, cx);
    } else if (a === "open" && gate) { const l = gateLinks(gate.text)[0]; if (l) exec("open", [l.url]); }
  }

  // the reply input, with a way out
  replyBox(t) {
    return h_flex().id("reply").w_full().gap(4).items_center().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(Input.new(this.answer).flex_1().min_w(0).h(28).px(6).rounded(5).border_1().border_color(t.accent).bg(t.background).text_size(12))
      .child(this.btn(t, "reply:cancel", "Cancel", () => { this.reply = null; this.answer.set_value(""); }));
  }

  // on the selected card (or the selected lead strip), each button marks the letter of the key that presses it
  keyOf(id) {
    const part = this.selKey && id.startsWith(`${this.selKey}:`) ? id.slice(this.selKey.length + 1)
      : this.selId === "@lead" && id.startsWith("lead:") ? id.slice(5) : null;
    return { peek: "p", ok: "a", no: "d", status: "s", tell: "r", link0: "o" }[part] ?? null;
  }

  btn(t, id, label, on, primary) {
    const [before, mark, after, chip] = keyMark(label, this.keyOf(id)), ink = primary ? t.background : t.accent;
    return h_flex().id(id).px(8).py(3).rounded(5).border_1().border_color(primary ? t.accent : t.border).bg(primary ? t.accent : t.raised)
      .text_color(primary ? t.background : t.foreground).text_size(11).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); on(cx); cx.notify(); })
      .child(before).when(!!mark, (e) => e.child(div().text_color(ink).font_weight(800).underline().child(mark))).child(after)
      .when(!!chip, (e) => e.child(div().ml(4).px(3).rounded(3).border_1().border_color(t.accent).text_color(t.accent).child(chip)));
  }

  // a closed task's card: what it left (note, PR) and what was decided on it
  closedCard(t, tk, c, tag) {
    return v_flex().id(`${tk.id}/${c.id}`).w_full().flex_none().p(8).gap(4).rounded(7).border_1().border_color(t.border).bg(t.raised)
      .child(sans(12, t.foreground, c.title).font_semibold().w_full().max_h(34).overflow_hidden())
      .when(!!tag, (e) => e.child(mono(10, t.dim, tag)))
      .when(!!c.note, (e) => e.child(sans(11, t.muted, fullText(c.note)).w_full().max_h(48).overflow_hidden()))
      .children(decisionLines(c).map((l) => sans(11, t.dim, l).w_full().truncate()))
      .when(!!c.pr, (e) => e.child(h_flex().child(this.btn(t, `${tk.id}/${c.id}:pr`, "↗ PR", () => exec("open", [c.pr])))));
  }

  card(t, tk, c) {
    const key = `${tk.id}/${c.id}`, why = this.why[key]?.text ?? "", g = c.gate, q = g?.kind === "question";
    const line = waitLine(c, Date.now()), tag = c.col === "parked" ? COL_TEXT.parked : c.issue ?? (c.reason ? "new" : "");
    const replying = c.id !== "lead" && !this.reply?.check && this.reply?.task === tk.id && this.reply?.card === c.id, open = !!this.expanded?.[key], links = gateLinks(g?.text), long = !!g && headline(g.text) !== g.text.trim();
    const acts = [];
    if (tk.state !== "open") return this.closedCard(t, tk, c, tag);
    const ql = questionsLeft(g), kind = askKind(c), ans = kind === "answer" ? answerParts(g.text) : null, more = ans ? !!ans.details || gateCommands(g.text).length > 0 : long;
    const owner = c.col === "land" || c.col === "stuck";
    if (c.col === "land") {
      acts.push(this.btn(t, `${key}:ok`, this.landing === key ? "Landing…" : "Land", (cx) => this.landOwner(tk, c, cx), true));
      acts.push(this.btn(t, `${key}:no`, "Decline", () => { this.reply = { task: tk.id, card: c.id, cardLand: true }; this.answer.focus(); }));
    }
    if (c.col === "stuck") {
      if (tk.lead?.terminal) acts.push(this.btn(t, `${key}:peek`, "Peek lead", () => run("terminal.peek", { terminal: tk.lead.terminal }), true));
      acts.push(this.btn(t, `${key}:tell`, "Tell lead", () => { this.leadFolded = false; this.leadInput.focus(); }));
      if (tk.lead?.session) acts.push(this.btn(t, `${key}:status`, "Status", (cx) => this.stuckAsk(tk, c, cx)));
    }
    if (owner && c.pr) acts.push(this.btn(t, `${key}:pr`, `↗ #${c.pr.split("/").pop()}`, () => exec("open", [c.pr])));
    if (c.terminal && !owner) acts.push(this.btn(t, `${key}:peek`, "Peek", () => run("terminal.peek", { terminal: c.terminal }), kind === "command"));
    if (c.col === "queued") acts.push(this.btn(t, `${key}:start`, "Start now", (cx) => this.act(["card", "start", tk.id, c.id], `started ${c.id}`, cx)));
    if (kind === "answer") acts.push(this.btn(t, `${key}:ok`, "Proceed", (cx) => this.decide(key, "approve", tk, c, g, cx), true));
    else if (g && !q) { acts.push(this.btn(t, `${key}:ok`, "Approve", (cx) => this.decide(key, "approve", tk, c, g, cx), true));
      acts.push(this.btn(t, `${key}:no`, "Decline", (cx) => this.decide(key, "decline", tk, c, g, cx))); }
    if (c.session && !g && !owner) acts.push(this.btn(t, `${key}:status`, "Status", (cx) => { (this.asked ??= {})[key] = Date.now(); this.act(["send", tk.id, c.id, STATUS_ASK], `asked ${c.id} for status`, cx); }));
    if (c.session && !g && !owner) acts.push(this.btn(t, `${key}:tell`, "Tell", () => { this.reply = { task: tk.id, card: c.id, question: false }; this.answer.focus(); }));
    const box = g ? this.inputs?.[key] : null;
    const picked = this.selKey === key;
    return v_flex().id(key).w_full().flex_none().p(8).gap(4).rounded(7).cursor_pointer()
      .on_click((_e, cx) => { cx.stop_propagation(); this.select(c.id); cx.notify(); }).border_1().border_color(picked ? t.foreground : c.col === "needs" ? t.accent : t.border).bg(picked ? t.selected : t.raised)
      .when(!!kind, (e) => e.child(h_flex().child(this.kindBadge(t, kind))))
      .child(sans(12, t.foreground, c.title).font_semibold().w_full().max_h(34).overflow_hidden())
      .when(kind === "command", (e) => e.child(sans(12, t.foreground, "Waiting at a prompt in its terminal, often a command to approve. Peek to answer it.").w_full()))
      .when(!!line, (e) => e.child(sans(11, { ci: t.working, run: t.working, stuck: t.blocked, land: t.foreground }[c.col] ?? t.accent, line).w_full()))
      .when(!!guessChip(c), (e) => e.child(h_flex().child(h_flex().px(5).rounded(4).border_1().border_color(t.accent).child(mono(10, t.accent, guessChip(c)).truncate()))))
      .child(h_flex().w_full().gap(6).child(mono(10, t.dim, tag).flex_1().min_w(0).truncate()).when(c.col === "working", (e) => e.child(mono(10, t.dim, ago(c.created, Date.now())).flex_none())))
      .when(!!g && !!lastAnswer(c), (e) => e.child(sans(11, t.dim, lastAnswer(c)).w_full().truncate()))
      .when(!!g && kind !== "answer" && !ql, (e) => e.child(sans(12, t.foreground, `${g.kind}: ${open ? g.text : headline(g.text)}`).w_full()))
      // a question gate (kuchbhi#1469): its context, then each question with its options; one tap answers that question
      .when(!!ql, (e) => e.child(h_flex().w_full().gap(6).child(sans(12, t.foreground, open ? g.text : headline(g.text)).flex_1().min_w(0))
          .child(mono(10, t.accent, `${ql.total - ql.left} of ${ql.total} answered`).flex_none()))
        .children(g.questions.map((qq, i) => qq.pick != null
          ? sans(11, t.working, `✓ ${qq.q} · ${qq.pick}`).w_full()
          : v_flex().w_full().gap(3).pt(4).border_t(1).border_color(t.border)
            .child(sans(12, t.foreground, `${i + 1}. ${qq.q}`).font_semibold().w_full())
            .when(!!qq.why, (e) => e.child(sans(11, t.muted, qq.why).w_full()))
            .child(h_flex().w_full().flex_wrap().gap(4).children(qq.options.map((o, j) =>
              this.btn(t, `${key}:q${i}o${j}`, o.recommended ? `${o.label} · recommended` : o.label,
                (cx) => this.act(answerArgs(tk.id, c.id, g, o.label, i), `answered ${c.id} question ${i + 1}`, cx), o.recommended)))))))
      .when(!!ans, (e) => e.child(sans(12, t.foreground, ans.answer).w_full())
        .when(!!ans.recommend, (e) => e.child(sans(12, t.accent, `Recommend: ${ans.recommend}`).w_full()))
        .when(open && !!ans.details, (e) => e.child(sans(11, t.muted, ans.details).w_full())))
      .children((g && (kind !== "answer" || open) ? gateCommands(g.text) : []).map((cmd, i) => h_flex().id(`${key}:cmd${i}`).w_full().gap(4).items_center().p(4).rounded(5).bg(t.background)
        .child(mono(10, t.foreground, cmd).flex_1().min_w(0).truncate())
        .child(this.btn(t, `${key}:copy${i}`, "Copy", () => { exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", cmd]); this.flash = "command copied"; }))
        .child(this.btn(t, `${key}:run${i}`, "Run it", (cx) => ql
          ? this.act(["send", tk.id, c.id, `Yes, run it yourself: ${cmd}`], `${c.id} will run it`, cx)
          : q ? this.act(["answer", tk.id, c.id, `Yes, run it yourself: ${cmd}`], `${c.id} will run it`, cx)
          : this.act(["approve", tk.id, c.id, "--at", g.at, `Run it yourself: ${cmd}`], `${c.id} will run it`, cx)))))
      .when(links.length > 0, (e) => e.child(h_flex().w_full().flex_wrap().gap(4).children(links.map((l, i) =>
        this.btn(t, `${key}:link${i}`, `${/\.(mp4|mov|webm)$/i.test(l.url) ? "▶ " : "↗ "}${l.label.length > 26 ? `${l.label.slice(0, 25)}…` : l.label}`, () => exec("open", [l.url]))))))
      .when(more, (e) => e.child(div().id(`${key}:more`).text_size(11).text_color(t.accent).cursor_pointer()
        .on_click((_e, cx) => { cx.stop_propagation(); (this.expanded ??= {})[key] = !open; cx.notify(); }).child(open ? "Less" : "Details")))
      // after Status, the card shows the session's last message in full instead of one line
      .when(!g && !!this.asked?.[key] && !!this.why[key]?.full, (e) => e.child(v_flex().w_full().gap(2)
        .child(h_flex().w_full().child(sans(11, t.working, "Last message").flex_1()).child(div().id(`${key}:hide`).text_size(11).text_color(t.accent).cursor_pointer()
          .on_click((_e, cx) => { cx.stop_propagation(); delete this.asked[key]; cx.notify(); }).child("Hide")))
        .child(sans(11, t.foreground, this.why[key].full).w_full().max_h(84).overflow_hidden())))
      .when(!g && !this.asked?.[key] && !!why, (e) => e.child(h_flex().w_full().gap(4).child(sans(11, c.col === "working" ? t.working : t.dim, c.col === "working" ? "Now" : "Last").flex_none()).child(sans(11, t.muted, why).flex_1().min_w(0).truncate())))
      .when(replying && !!this.reply?.cardLand, (e) => e.child(sans(11, t.accent, "Why hold it? Type, then ↵")))
      .when(replying, (e) => e.child(this.replyBox(t)))
      .when(acts.length > 0, (e) => e.child(h_flex().w_full().flex_wrap().gap(4).children(acts)))
      .when(!!box, (e) => e.child(div().id(`${key}:box`).w_full().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(box).w_full().h(28).px(6).rounded(5).border_1().border_color(t.accent).bg(t.background).text_size(12))));
  }

  render() {
    if (this.opener) return div();
    if (this.helpView) return this.helpPage();
    const t = theme(), tk = this.tasks.find((x) => x.id === this.sel) ?? (this.closed ?? []).find((x) => x.id === this.sel), terms = this.terms();
    const shut = !!tk && tk.state !== "open";
    const folded = !!this.folded, fold = this.btn(t, "fold", folded ? "»" : "«", () => { this.folded = !folded; });
    const list = v_flex().w(folded ? 44 : 240).flex_none().h_full().border_r(1).border_color(t.border).bg(t.chrome)
      .child(folded ? div().p(8).child(fold) : h_flex().w_full().gap(6).items_center().px(12).pt(10).pb(6)
        .child(sans(13, t.foreground, "Tasks").font_semibold().flex_1()).child(this.pill(t))
        .child(this.btn(t, "next", "Next lead", (cx) => this.findNext(cx))).child(fold))
      .when(!folded && !!this.presMenu, (e) => e.child(this.presMenuView(t)))
      .when(!folded, (e) => e.child(div().px(10).pb(8).child(Input.new(this.newTask).w_full().h(30).px(8).rounded(6).border_1().border_color(t.border).bg(t.background).text_size(12))))
      .when(!folded && !!this.next, (e) => e.child(this.nextList(t)))
      .child(v_flex().id("tasks").w_full().flex_1().min_h(0).overflow_y_scrollbar()
        .when(!!this.parked && !folded, (e) => e.child(v_flex().id("parked").mx(8).my(4).px(8).py(6).gap(1).rounded(6).border_1().border_dashed().border_color(t.border)
          .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.openOverview(this.parked.key, this.parked.title, cx))
          .child(sans(12, t.muted, this.parked.title).w_full().truncate()).child(mono(10, t.accent, "not started · click to see it"))))
        .children(this.tasks.map((x) => {
        const xs = Object.values(this.groups(x)).flat(), badge = taskBadge([...xs.map((c) => c.col), ...checkItems(x).map(() => "needs"), ...landFor(x.line, this.land ?? [], xs).map((a) => this.lv(a)).filter((v) => !v.settled).map((v) => (v.record && !v.stuck ? "working" : "needs"))]), dot = { needs: t.accent, working: t.working }[badge] ?? t.dim;
        return h_flex().id(`task:${x.id}`).w_full().px(folded ? 18 : 12).py(7).gap(8).items_center().cursor_pointer().when(x.id === this.sel, (e) => e.bg(t.selected))
          .on_click((_e, cx) => { this.pickTask(x.id); cx.notify(); })
          .child(div().size(8).flex_none().rounded(4).bg(dot)).when(!folded, (e) => e.child(sans(12, t.foreground, x.line).flex_1().min_w(0).truncate()));
      })))
      .when(!folded && (this.closed ?? []).length > 0, (e) => e.child(v_flex().id("closed").w_full().max_h(260).overflow_y_scrollbar()
        .child(div().id("closed:fold").px(12).py(6).text_size(11).text_color(t.accent).cursor_pointer()
          .on_click((_e, cx) => { cx.stop_propagation(); this.showClosed = !this.showClosed; cx.notify(); }).child(`${this.showClosed ? "▾" : "▸"} Closed (${this.closed.length})`))
        .when(!!this.showClosed, (e) => e.children(this.closed.map((x) => h_flex().id(`closed:${x.id}`).w_full().px(12).py(5).gap(8).items_center().cursor_pointer()
          .when(x.id === this.sel, (e) => e.bg(t.selected)).on_click((_e, cx) => { this.pickTask(x.id); cx.notify(); })
          .child(sans(11, t.muted, x.line).flex_1().min_w(0).truncate()).child(mono(10, t.dim, x.closedAt.slice(5, 10)).flex_none()))))))
      .when(!folded, (e) => e.child(sans(10, t.dim, "? keys").px(12).py(4)))
      .when(!folded && !!(this.flash || this.err), (e) => e.child(sans(11, this.err ? t.blocked : t.working, this.err || this.flash).px(12).py(6)));
    const landing = this.landStrip(t);
    if (!tk) return this.keys(h_flex().size_full().relative().bg(t.background).text_color(t.foreground).child(list).child(v_flex().flex_1().min_w(0).h_full()
      .when(!!landing, (e) => e.child(landing)).child(div().p(20).child(sans(13, t.muted, this.err || "No open task. Type one on the left."))))
      .when(!!this.ov, (e) => e.child(this.overview(t))));
    const g = this.groups(tk), lead = terms[tk.lead?.terminal], leadWhy = this.why[`${tk.id}/lead`]?.text ?? "";
    const header = v_flex().w_full().flex_none().px(14).py(10).gap(6).border_b(1).border_color(t.border)
      .child(h_flex().w_full().gap(8).items_center().child(sans(15, t.foreground, tk.line).font_semibold().flex_1().min_w(0).truncate())
        .when(!shut, (e) => e.child(this.btn(t, "stop", "Stop task", (cx) => this.act(["stop", tk.id], `stopped ${tk.id}`, cx)))))
      .when(tk.kind !== "ask", (e) => e.child(this.finishLine(t, tk)))
      .when(!shut && !!this.mcp?.[tk.cwd]?.problems?.length, (e) => e.child(h_flex().w_full().gap(6).items_center()
        .child(mono(10, t.blocked, "MCP down").flex_none())
        .child(sans(11, t.foreground, this.mcp[tk.cwd].problems.map((p) => `${p.name}: ${p.why}`).join(" · ")).flex_1().min_w(0).truncate())
        .child(this.btn(t, "mcp:recheck", this.mcp[tk.cwd].busy ? "Checking…" : "Recheck", (cx) => {
          if (this.mcp[tk.cwd].busy) return;
          this.mcp[tk.cwd].at = 0; this.readMcp(cx);
        }))))
      .when(!shut && !this.fresh(), (e) => e.child(sans(11, t.blocked, "Board server not running: this desk keeps the clock and wakes the leads").w_full().truncate()))
      .when(!shut && !!capLine(ownerItems(tk, g, this.liveLand()), this.pres()), (e) => e.child(mono(11, t.accent, capLine(ownerItems(tk, g, this.liveLand()), this.pres()))))
      .when(!shut, (e) => e.child(this.summaryView(t, tk, g)))
      .child(shut ? this.closedStrip(t, tk) : this.leadStrip(t, tk, lead, leadWhy));
    this.selKey = this.selId && this.selId !== "@lead" ? `${tk.id}/${this.selId}` : null;
    if (this.selId) (this.lastSel ??= {})[tk.id] = this.selId;
    const ids = COLUMNS.map(([k]) => g[k].map((x) => x.id));
    const lands = (shut ? [] : landFor(tk.line, this.land ?? [], Object.values(g).flat())).map((a) => [a, this.lv(a)]).filter(([, v]) => !v.settled);
    const cols = h_flex().id("cols").w_full().flex_1().min_h(0).gap(8).p(10).items_start()
      .on_click((_e, cx) => { this.select(clickSel(this.lastSel?.[tk.id], ids)); cx.notify(); }).children(COLUMNS.map(([k, label]) => {
      // an ask waiting on the lead's review record sits in Working until its 30 minutes are up
      const waits = ([, v]) => v.record && !v.stuck, extra = k === "needs" ? lands.filter((x) => !waits(x)) : k === "working" ? lands.filter(waits) : [], checks = k === "needs" && !shut ? checkItems(tk) : [], n = g[k].length + extra.length + checks.length;
      return v_flex().id(`col:${k}`).flex_1().min_w(150).h_full().gap(6)
        .child(sans(11, k === "needs" && n ? t.accent : t.dim, `${label} ${n || ""}`).font_semibold())
        .child(v_flex().id(`col-body:${k}`).w_full().flex_1().min_h(0).gap(6).overflow_y_scrollbar()
          .children(extra.map(([a, v]) => this.landCard(t, a, v, k === "needs" ? "needs" : "work"))).children(g[k].map((c) => this.card(t, tk, c))).children(checks.map((x) => this.checkCard(t, tk, x))));
    }));
    return this.keys(h_flex().size_full().relative().bg(t.background).text_color(t.foreground).child(list).child(v_flex().flex_1().min_w(0).h_full().when(!!landing, (e) => e.child(landing)).child(header).child(cols))
      .when(!!this.ov, (e) => e.child(this.overview(t))));
  }
}
