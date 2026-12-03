// The task board's pure logic (kuchbhi#1410), tested with node --test. main.js only reads, polls and draws.
// A card's column is worked out from facts (its task file entry, its terminal's status, its PR), never reported by an agent.

const URGENCY = ["needs", "stalled", "working", "review", "queued", "done", "parked"];
export const COLUMNS = [["queued", "Queued"], ["working", "Working"], ["needs", "Needs you"], ["review", "In review"], ["done", "Done"]];

// column(card, {term, pr}): term = the card's terminal from terminals() (null when gone), pr = "OPEN" | "MERGED" | "CLOSED" | undefined
export function column(c, { term, pr } = {}) {
  if (c.gate) return "needs";
  if (c.state === "done") return "done";
  if (c.state === "parked") return "parked";
  if (c.state === "queued" || (!c.terminal && !c.session)) return "queued";
  const alive = term && term.state === "live";
  if (alive && term.status === "blocked") return "needs";
  // a merged PR finishes the card only once its session stops working: a card can land one PR and start the next
  if (pr === "MERGED" && !(alive && term.status === "working")) return "done";
  if (alive && term.status === "working") return "working";
  if (c.pr && pr === "OPEN") return "review";
  return "stalled";
}

export function taskBadge(cols) {
  if (!cols.length) return "empty";
  for (const u of ["needs", "stalled", "working"]) if (cols.includes(u)) return u;
  return cols.some((c) => c === "queued" || c === "review") ? "working" : "done";
}

// columns(task, {terms, prs}): cards grouped by column; parked sits in Done and stalled in Working, each with a tag.
// A stalled card waits on its lead (the board wakes the lead), not on the owner, so it never sits in Needs you.
// The lead's own gate (finish line, done, question) shows as a Needs-you card with id "lead".
export function columns(task, { terms = {}, prs = {} } = {}) {
  const g = Object.fromEntries(COLUMNS.map(([k]) => [k, []]));
  for (const c of task.cards ?? []) {
    const col = column(c, { term: c.terminal ? terms[c.terminal] ?? null : null, pr: c.pr ? prs[c.pr] : undefined });
    const into = col === "stalled" ? "working" : col === "parked" ? "done" : col;
    g[into].push({ ...c, col });
  }
  // an ask's answer is titled by what the owner typed (kuchbhi#1452)
  if (task.lead?.gate) g.needs.unshift({ id: "lead", title: task.kind === "ask" ? task.line : "Lead", gate: task.lead.gate, terminal: task.lead.terminal, col: "needs" });
  g.needs.sort((a, b) => URGENCY.indexOf(a.col) - URGENCY.indexOf(b.col));
  return g;
}

// the last assistant text block in a Claude Code JSONL tail; a cut first line and tool calls are skipped
export function lastAssistantText(text) {
  const lines = String(text ?? "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch { continue; }
    if (o?.type !== "assistant") continue;
    const parts = (o.message?.content ?? []).filter((p) => p?.type === "text" && p.text?.trim());
    if (parts.length) return parts.map((p) => p.text).join(" ");
  }
  return null;
}

// one line of at most 140 characters: the log's text, else the last non-blank screen line
export function whyText(logText, screen) {
  const src = logText ?? String(screen ?? "").split("\n").map((l) => l.trim()).filter((l) => l && l !== "❯").pop() ?? "";
  return src.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim().slice(0, 140);
}

// Claude Code keeps a session's log in ~/.claude/projects/<cwd with every / and . turned into ->/<session>.jsonl
export function logPath(home, cwd, session) {
  return `${home}/.claude/projects/${String(cwd).replace(/[/.]/g, "-")}/${session}.jsonl`;
}

// cards that moved into done, stalled or review since the last look; the first look (prev null) and new cards wake nobody
export function wakes(prev, now) {
  if (!prev) return [];
  return Object.entries(now).filter(([id, col]) => id in prev && prev[id] !== col && ["done", "stalled", "review"].includes(col)).map(([id, col]) => ({ id, col }));
}

// the line a lead gets for one card; a PR in review waits on someone, so the lead lands it or asks the owner
export const wakeLine = (id, title, col) => col === "review"
  ? `${id} (${title}) has an open PR: land it, or raise a landing ask if only the owner may land it` : `${id} (${title}) is ${col}`;

export function cliArgv(args) { return ["work", ["task", ...args]]; }

export const COL_TEXT = { needs: "needs you", stalled: "idle, the lead is told", parked: "parked", working: "working", review: "in review", queued: "queued", done: "done" };

// the board's one line reaches the lead only between turns: typed into a prompt it could pick that prompt's answer.
// A lead whose terminal is gone takes it too: `task send` resumes the session.
export function leadCanTake(term) { return !term || term.state !== "live" || term.status === "idle" || term.status === "done"; }

// The toggle key: open the Tasks tab, switch to it, or from it go back to where you were.
export function toggleTab({ spaces, panes, focused, from, mod }) {
  const tab = panes.find((p) => p.mod === mod)?.tab;
  const space = tab && spaces.find((s) => s.tabs.some((t) => t.id === tab));
  const go = (s, t) => [...(s !== focused?.space ? [["space.select", { id: s }]] : []), ["tab.select", { id: t }]];
  if (space && focused?.tab === tab) {
    const back = from && spaces.find((s) => s.id === from.space && s.tabs.some((t) => t.id === from.tab));
    return { steps: back ? go(back.id, from.tab) : [], from };
  }
  const here = focused ? at(focused) : from;
  return { steps: space ? go(space.id, tab) : [["tab.new", { mod, name: "Tasks" }]], from: here };
}
const at = (f) => ({ space: f.space, tab: f.tab });

// the newest step in a Claude Code JSONL tail: its words, else the tool it is running and what for
export function lastActivity(text) {
  const lines = String(text ?? "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch { continue; }
    if (o?.type !== "assistant") continue;
    const parts = o.message?.content ?? [];
    const words = parts.filter((p) => p?.type === "text" && p.text?.trim()).map((p) => p.text).join(" ");
    if (words) return words;
    const tool = parts.filter((p) => p?.type === "tool_use").pop();
    if (tool) {
      const a = tool.input ?? {}, name = String(tool.name).split("__").pop(), what = a.description ?? a.command ?? a.file_path ?? a.pattern ?? a.prompt ?? a.url ?? "";
      return what ? `${name}: ${what}` : name;
    }
  }
  return null;
}

// leads that run with no pane show nowhere in the sidebar; each gets a tab once (asked: terminals already sent)
export function leadsToKeep(tasks, terms, panes, asked) {
  return tasks.map((t) => ({ task: t.id, terminal: t.lead?.terminal })).filter(({ terminal }) =>
    terminal && terms[terminal]?.state === "live" && !panes.some((p) => p.terminal === terminal) && !asked.has(terminal));
}

export function ago(iso, now) {
  if (!iso) return "";
  const m = Math.floor((now - Date.parse(iso)) / 60000);
  return m < 1 ? "<1m" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}

// links in a gate's text, in order, once each: markdown links, URLs, absolute file paths, owner/repo#N
const LINK = /\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s)'"<>]+)|(?<![\w/])(\/(?:[\w.@-]+\/)+[\w.@-]+\.[A-Za-z0-9]+)|\b([\w.-]+\/[\w.-]+)#(\d+)\b/g;
const trim = (u) => u.replace(/[.,;:]+$/, "");
function linkLabel(url) {
  const gh = url.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)(#issuecomment)?/);
  if (gh) return `${gh[1]}#${gh[2]}${gh[3] ? " comment" : ""}`;
  return url.replace(/[?#].*$/, "").replace(/\/$/, "").split("/").pop() || url;
}
export function gateLinks(text) {
  const out = [], seen = new Set();
  for (const m of String(text ?? "").matchAll(LINK)) {
    const l = m[1] ? { label: m[1], url: m[2] } : m[3] || m[4] ? { label: null, url: trim(m[3] ?? m[4]) }
      : { label: `${m[5]}#${m[6]}`, url: `https://github.com/${m[5]}/issues/${m[6]}` };
    if (seen.has(l.url)) continue;
    seen.add(l.url); out.push({ label: l.label ?? linkLabel(l.url), url: l.url });
  }
  return out;
}

// a gate's first sentence with its links taken out: what the card asks, in one line
export function headline(text) {
  const plain = String(text ?? "").replace(LINK, (m, label) => label ?? "").replace(/\s+/g, " ").replace(/\s+([.,;:?!])/g, "$1").trim();
  return plain.match(/^.*?[.?!](?=\s|$)/)?.[0] ?? plain;
}

// open gates keyed "<task>/<card>" with the gate's `at`: the ones that are new or replaced since the last look
export function newlyWaiting(prev, now) {
  if (!prev) return [];
  return Object.keys(now).filter((k) => prev[k] !== now[k]);
}

// what to lead next, from the Zaksha board's items: open epics, and Ready P0/P1 cards; none an open task already names.
// subs (epicSubs) keys each epic's sub-issues by repo#N; with it, an epic counts only when one of its cards is Ready or In progress.
const STATUS_RANK = { "In progress": 0, Ready: 1, "Needs answer": 2 };
const prio = (p) => (/^P\d$/.test(p ?? "") ? Number(p[1]) : 9);
const keyOf = (c) => `${c.repository}#${c.number}`;
const isEpic = (i) => /^Epic \d+:/.test(i.content?.title ?? "");
const hasKey = (line, key) => !!key && line.split(key).slice(1).some((after) => !/^\d/.test(after));
const named = (tasks, c) => tasks.some((t) => hasKey(t.line, keyOf(c)) || hasKey(t.line, c.url));
const rank = (i) => (isEpic(i) ? 1 : prio(i.priority) === 0 ? 0 : 2);
const COUNT_ORDER = ["Ready", "In progress", "Blocked", "Backlog", "Needs answer"];
function tally(items, list) {
  const status = Object.fromEntries(items.filter((i) => i.content?.number).map((i) => [keyOf(i.content), i.status]));
  const open = list.filter((x) => !x.closed).map((x) => status[x.key] ?? "not on board");
  const n = (s) => open.filter((x) => x === s).length;
  const words = [...COUNT_ORDER, "not on board"].filter(n).map((s) => `${n(s)} ${s.toLowerCase()}`).join(" · ");
  return { open, words, live: n("Ready") + n("In progress") };
}
export function nextLeads(items, tasks, subs = null, max = 10) {
  return items.filter((i) => i.content?.number && i.status in STATUS_RANK && !named(tasks, i.content)
      && (isEpic(i) ? !subs?.[keyOf(i.content)] || tally(items, subs[keyOf(i.content)]).live > 0 : i.status === "Ready" && prio(i.priority) <= 1))
    // P0 cards, then epics (by status, then priority), then the other cards
    .sort((a, b) => rank(a) - rank(b) || STATUS_RANK[a.status] - STATUS_RANK[b.status] || prio(a.priority) - prio(b.priority))
    .slice(0, max)
    .map((i) => {
      const list = isEpic(i) ? subs?.[keyOf(i.content)] : null, t = list ? tally(items, list) : null;
      const counts = t ? COUNT_ORDER.slice(0, 2).map((s) => [t.open.filter((x) => x === s).length, s]).filter(([n]) => n).map(([n, s]) => `${n} ${s.toLowerCase()}`).join(" · ") : "";
      return { key: keyOf(i.content), number: i.content.number, title: i.content.title, status: i.status, priority: i.priority ?? "", counts,
        line: `${i.content.title} (${i.content.repository}#${i.content.number})` };
    });
}

// open epics with nothing to lead (every card closed, only blocked or backlog cards left, or the epic parked), and why
export function stuckEpics(items, tasks, subs) {
  return items.filter((i) => isEpic(i) && i.status && i.status !== "Done" && !named(tasks, i.content) && subs?.[keyOf(i.content)])
    .map((i) => ({ i, list: subs[keyOf(i.content)] }))
    .filter(({ i, list }) => !(i.status in STATUS_RANK) || tally(items, list).live === 0)
    .map(({ i, list }) => {
      const t = tally(items, list);
      const why = !t.open.length ? `all ${list.length} cards closed`
        : !(i.status in STATUS_RANK) ? `epic in ${i.status}${t.words ? ` · ${t.words}` : ""}`
        : t.open.length === 1 ? `1 card left, ${t.open[0]}` : t.words;
      return { number: i.content.number, title: i.content.title, why, line: `${i.content.title} (${keyOf(i.content)})` };
    });
}

// Next lead overview (kuchbhi#1444): what an epic (or a plain card) holds, from the board's items and the epic's sub-issues.
// Waiting on you = cards in Needs answer plus open asks (`work ask pending <epic>`), never free-text notes. subs null = not loaded.
const OV_GROUPS = ["Ready", "Next", "In progress", "Blocked", "Backlog", "Inbox"];
export function leadOverview(key, items, subs, { asks = [] } = {}) {
  const byKey = Object.fromEntries((items ?? []).filter((i) => i.content?.number).map((i) => [keyOf(i.content), i]));
  const i = byKey[key]; if (!i) return null;
  const epic = isEpic(i), list = epic ? subs?.[key] ?? null : null, open = (list ?? []).filter((x) => !x.closed && byKey[x.key]?.status !== "Done");
  const card = (k, it) => ({ key: k, number: Number(k.split("#").pop()), title: it?.content.title ?? `#${k.split("#").pop()}`, priority: it?.priority ?? "",
    ...(it?.status === "Blocked" && it.note ? { note: it.note } : {}) });
  const waiting = open.filter((x) => byKey[x.key]?.status === "Needs answer").map((x) => card(x.key, byKey[x.key]));
  const mine = new Set([key, ...open.map((x) => x.key)]);
  for (const a of asks) {
    const k = a.card ?? a.epic;
    if (a.open && mine.has(k) && !waiting.some((w) => w.key === k)) waiting.push({ ...card(k, byKey[k]), title: a.title });
  }
  const statusOf = (x) => byKey[x.key]?.status ?? "Not on the board", asked = new Set(waiting.map((w) => w.key));
  const rest = open.filter((x) => statusOf(x) !== "Needs answer" && !asked.has(x.key)), seen = [...new Set(rest.map(statusOf))];
  const groups = [...OV_GROUPS.filter((g) => seen.includes(g)), ...seen.filter((g) => !OV_GROUPS.includes(g))]
    .map((status) => ({ status, cards: rest.filter((x) => statusOf(x) === status).map((x) => card(x.key, byKey[x.key])) }));
  const live = open.filter((x) => ["Ready", "In progress"].includes(statusOf(x))).length;
  const nothing = !list ? null : !open.length ? `all ${list.length} cards closed` : live ? null : "only blocked, backlog or waiting cards left";
  return { key, number: i.content.number, title: i.content.title, url: i.content.url, status: i.status ?? "", priority: i.priority ?? "", epic,
    line: `${i.content.title} (${key})`, count: list?.length ?? 0, done: (list ?? []).length - open.length, waiting, groups, nothing,
    partial: epic && !list ? "The card list did not load" : null };
}

// an issue body's goal (first paragraph that is not the finish line, headings dropped, at most 300 characters) and its
// finish line ("Ends when" / "Done when"), copied as written
const FINISH = /^\W*(ends|done) when\b/i;
export function bodyParts(body) {
  const paras = String(body ?? "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const flat = (p) => p.split("\n").map((l) => l.trim()).filter((l) => l && !/^#{1,6}\s/.test(l)).join(" ");
  const finish = paras.find((p) => FINISH.test(p));
  const goal = paras.filter((p) => p !== finish).map(flat).find(Boolean);
  return { goal: goal ? goal.slice(0, 300) : null, finish: finish ? flat(finish) : null };
}

// the parked Next lead ({key, title}) while it is still worth showing: no task names it and the board does not show it Done
export function parkedLive(parked, tasks, items) {
  if (!parked || tasks.some((t) => hasKey(t.line, parked.key))) return null;
  return items?.find((i) => i.content?.number && keyOf(i.content) === parked.key)?.status === "Done" ? null : parked;
}

// the epics GitHub search returned, each with its sub-issues keyed by repo#N
// open epics and their sub-issues; epicSubs reads the answer
export const EPICS_QUERY = 'query { search(query: "repo:zakshahq/kuchbhi is:issue is:open in:title Epic", type: ISSUE, first: 100) { nodes { ... on Issue { number title subIssues(first: 100) { nodes { number state repository { nameWithOwner } } } } } } }';

export function epicSubs(json, repo) {
  const out = {};
  for (const e of json?.data?.search?.nodes ?? []) {
    if (!/^Epic \d+:/.test(e?.title ?? "")) continue;
    out[`${repo}#${e.number}`] = (e.subIssues?.nodes ?? []).map((x) => ({ key: `${x.repository.nameWithOwner}#${x.number}`, closed: x.state === "CLOSED" }));
  }
  return out;
}

// the lead strip's word for its terminal: Herdr's "done" means a finished turn, not a finished task
export function leadState(term) {
  if (term?.state !== "live") return "not running: Tell resumes it";
  return { working: "working", done: "waiting on its cards", idle: "waiting on its cards", blocked: "stuck at a prompt: Peek" }[term.status]
    ?? "no status: a prompt may be waiting, Peek";
}

// the owner's last decision on a card, in one line
export function lastAnswer(card) {
  const d = card?.decisions?.at(-1); if (!d) return "";
  const m = String(d.answer).match(/^(approved|declined)(?:: (.*))?$/);
  if (!m) return `You answered: ${d.answer}`;
  return `You ${m[1]} the last ${d.kind}${m[2] ? `: ${m[2]}` : ""}`;
}

// `claude mcp list` lines ("name: command - ✔ Connected"): the servers that are not fully up, and what to do
export function mcpProblems(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = line.match(/^([\w.-]+): .* - (✔|!|✗) (.*)$/);
    if (!m || m[2] === "✔") continue;
    const why = /aws login/.test(m[3]) ? "session expired: run aws login" : m[3].replace(/^Connected · /, "").split(" — ")[0].trim().toLowerCase();
    out.push({ name: m[1], why });
  }
  return out;
}

// commands a gate asks for, in order, once each: `code spans` with a space in them, and what follows "Run:" up to "(", ". " or the end
export function gateCommands(text) {
  const out = [], s = String(text ?? "");
  for (const m of s.matchAll(/`([^`]+)`|\bRun: (.+?)(?= \(|\. |\.?$)/gm)) {
    const c = (m[1] ?? m[2]).trim();
    if (/^[a-z][\w.-]*\s+\S/.test(c) && !out.includes(c)) out.push(c);
  }
  return out;
}

// a message to read in full: its lines kept, link targets and markdown marks dropped, blank lines folded, at most 600 characters
export function fullText(text) {
  return String(text ?? "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|`/g, "")
    .split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() && !/^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(l))
    .map((l) => (/^\s*\|.*\|\s*$/.test(l) ? l.trim().slice(1, -1).split("|").map((c) => c.trim()).join(" · ") : l))
    .join("\n").slice(0, 600);
}

// the board's keys; the bare-key ones act only while no text box has the keyboard
const KEYS = { j: "down", down: "down", k: "up", up: "up", h: "left", left: "left", l: "right", right: "right",
  "]": "next-task", "[": "prev-task", enter: "peek", p: "peek", a: "approve", d: "decline", r: "reply", s: "status",
  o: "open", n: "new", "shift-n": "next-lead", 0: "lead", f: "fold", "shift-r": "recheck", "shift-/": "help", "?": "help", escape: "escape",
  "shift-l": "land" };
export const keyAction = (keystroke) => KEYS[keystroke] ?? null;

// Ready to land (kuchbhi#1429): PRs only the owner may land wait as landing asks (`work ask open`). The board shows them,
// and Land asks the landing hook itself before it lands each one, so the hook's rules stay the only rules.
const PASSED = ["SUCCESS", "SKIPPED", "NEUTRAL"];
export const checksPass = (rollup) => Array.isArray(rollup) && rollup.every((c) => PASSED.includes(String(c.conclusion ?? c.state ?? "").toUpperCase()));
const WAITING = ["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS"];
const running = (rollup) => Array.isArray(rollup) && rollup.some((c) => !c.conclusion && (!c.state || WAITING.includes(String(c.state).toUpperCase())));

// one PR of an ask, as GitHub shows it now (views: "<repo>#<n>" -> gh pr view state, headRefOid, statusCheckRollup)
function prStatus(p, v) {
  if (p.progress === "landed" || v?.state === "MERGED") return ["landed", "landed"];
  if (p.key === "b") return ["held", "held by you"];
  if (p.key === "a" && p.by && p.by !== "owner") return ["not-yours", "answered by the lead; the hook needs the owner's answer"];
  if (!v) return ["reading", "reading GitHub…"];
  if (v.state === "CLOSED") return ["closed", "the PR was closed"];
  if (running(v.statusCheckRollup)) return ["running", "checks still running"];
  if (!checksPass(v.statusCheckRollup)) return ["red", "checks did not pass"];
  // the ask records the head it approved and its progress refuses another, so new commits need a new ask
  if (v.headRefOid !== p.head) return ["moved", "new commits since the ask; the lead has to ask again"];
  if (p.progress === "failed") return ["failed", p.reason || "the last try failed"];
  return ["ready", "checks passed"];
}

export function landView(ask, views) {
  const prs = ask.prs.map((p) => { const ref = `${p.repo}#${p.pr}`, [status, why] = prStatus(p, views[ref]);
    return { ref, repo: p.repo, pr: p.pr, url: `https://github.com/${p.repo}/pull/${p.pr}`, status, why }; });
  const left = prs.filter((p) => p.status !== "landed" && p.status !== "held");
  return { id: ask.id, epic: ask.epic ?? null, title: ask.title, why: ask.why_you ?? "", ts: ask.ts, state: ask.state, after: ask.after_landing ?? [], prs,
    landable: left.length > 0 && left.every((p) => ["ready", "failed"].includes(p.status)),
    // nothing left to land: the tick closes it within minutes, and the board stops showing it now
    settled: left.length === 0 };
}

// a card's own landing gate (kinds pr and hooks): Approve tells the card, and its lead lands the PR
const LAND_KINDS = ["pr", "hooks"];

// what a Needs-you card asks of the owner (kuchbhi#1451): land a PR, answer a prompt in its terminal (no gate: column() put it in
// Needs because the terminal is blocked, often a command to approve), answer a question, or approve anything else
export function askKind(c) {
  if (c.col !== "needs") return null;
  if (!c.gate) return "command";
  if (c.gate.kind === "answer") return "answer";
  return LAND_KINDS.includes(c.gate.kind) ? "land" : c.gate.kind === "question" ? "question" : "approve";
}
export const KIND_LABEL = { answer: "💬 Answer", land: "⇡ Land", command: "⌘ Command", question: "? Question", approve: "✓ Approve" };

// an ask's answer gate (kuchbhi#1452): the answer, then a "Recommend:" route, then "Details:" evidence
// Only a line that starts with the word splits, so "click Details: …" in the answer stays whole; **Recommend:** counts too.
const part = (word) => new RegExp(`(^|\\n)[ \\t*_]*${word}:[*_]*[ \\t]*`);
export function answerParts(text) {
  const s = String(text ?? "").trim(), dm = s.match(part("Details")), body = dm ? s.slice(0, dm.index) : s, rm = body.match(part("Recommend"));
  return { answer: (rm ? body.slice(0, rm.index) : body).trim(), recommend: rm ? body.slice(rm.index + rm[0].length).trim() : null,
    details: dm ? s.slice(dm.index + dm[0].length).trim() : "" };
}

// an ask whose answer has waited a day with no follow-up: the board closes it, and its answer stays in the archive.
// A session still working (on a follow-up typed late) is left alone.
export const askExpired = (t, now, term) => t?.kind === "ask" && t.lead?.gate?.kind === "answer" && term?.status !== "working"
  && now - Date.parse(String(t.lead.gate.at).split("#")[0]) > 86_400_000;

// the landing asks that show in a task's Needs you: those whose epic the task's line names
export const landFor = (line, asks) => asks.filter((a) => hasKey(String(line ?? ""), a.epic));

// a landing ask shows in the Needs you of the task whose line names its epic; only one no open task names stays apart
export const orphanLands = (tasks, asks) => asks.filter((a) => !tasks.some((t) => hasKey(String(t.line ?? ""), a.epic)));

// the PRs Land lands, in the batch's order: not landed, not held
export const landSteps = (ask, views) => ask.prs.filter((p) => !["landed", "held"].includes(prStatus(p, views[`${p.repo}#${p.pr}`])[0]));

// what the landing hook reads on stdin, for the one command the board will run
export const hookInput = (repo, n, head, cwd) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd,
  tool_input: { command: `gh pr merge ${n} --squash --match-head-commit ${head} -R ${repo} --delete-branch` } });

export function hookVerdict(stdout) {
  let o; try { o = JSON.parse(stdout)?.hookSpecificOutput; } catch {}
  if (!o) return { ok: false, why: "the landing hook gave no verdict" };
  return { ok: o.permissionDecision === "allow", why: String(o.permissionDecisionReason ?? "").replace(/^merge-green: /, "") };
}

// Land, for the desk board and the phone page (kuchbhi#1435): record the owner's Merge answer (if not yet), then each PR in the
// batch's order: read it from GitHub again, ask the landing hook, land, record. The first refusal or failure stops the chain;
// the ask stays, so Land tries again. exec(cmd, args) -> {code, stdout, stderr}; say(msg) reports each step.
const LAND_NOTE = "The task board lands these PRs now, in order; do not land them yourself. Do the after-landing steps once they have landed.";
export async function land(a, views, { exec, hook, cwd, say = () => {} }) {
  const ask = (args) => exec("work", ["ask", ...args]).catch((e) => ({ code: 1, stderr: String(e) }));
  const last = (r) => String(r?.stderr ?? "").trim().split("\n").pop();
  const done = (ok, msg) => { say(msg); return { ok, msg }; };
  if (a.state === "waiting") {
    const r = await ask(["answer", a.id, "--key", "a", "--by", "owner", "--via", "screen", "--note", LAND_NOTE]);
    if (r?.code !== 0) return done(false, `not landed: ${last(r)}`);
  }
  for (const p of landSteps(a, views)) {
    const ref = `${p.repo}#${p.pr}`, now = async () => { const v = await exec("gh", ["pr", "view", String(p.pr), "-R", p.repo, "--json", "headRefOid,state"]).catch(() => null);
      try { return JSON.parse(v.stdout); } catch { return null; } };
    const record = async () => { const r = await ask(["progress", a.id, "--pr", ref, "--state", "landed"]);
      if (r?.code !== 0) { done(false, `${ref} landed, but the ask did not record it: ${last(r)}`); return false; } say(`landed ${ref}`); return true; };
    const fail = async (why) => { await ask(["progress", a.id, "--pr", ref, "--state", "failed", "--reason", why]); return done(false, `${ref} not landed: ${why}`); };
    const pr = await now();
    if (!pr?.headRefOid) return done(false, `not landed: could not read ${ref} from GitHub`);
    if (pr.state === "MERGED") { if (!(await record())) return { ok: false, msg: `${ref} landed, but the ask did not record it` }; continue; } // landed elsewhere since the last read
    // the hook may accept a new head with the same diff; the owner approved this head only
    if (pr.headRefOid !== p.head) return fail("new commits since the ask; the lead has to ask again");
    const h = await exec("sh", ["-c", 'printf %s "$1" | bash "$2"', "sh", hookInput(p.repo, p.pr, pr.headRefOid, cwd), hook]).catch(() => null);
    const verdict = hookVerdict(h?.stdout ?? "");
    if (!verdict.ok) return fail(verdict.why);
    const m = await exec("gh", ["pr", "merge", String(p.pr), "--squash", "--match-head-commit", pr.headRefOid, "-R", p.repo, "--delete-branch"]).catch((e) => ({ code: 1, stderr: String(e) }));
    // a failed call whose PR GitHub shows merged anyway (someone else landed it) is a landing, not a failure
    if (m?.code !== 0 && (await now())?.state !== "MERGED") return fail(last(m) || "gh did not land it");
    if (!(await record())) return { ok: false, msg: `${ref} landed, but the ask did not record it` };
  }
  return done(true, a.after_landing?.length ? `landed. Next: ${a.after_landing.join("; ")}` : "landed");
}

// the selected card as {col, row} over the columns' card counts; col -1 is the lead strip
export function moveSel(counts, cur, dir) {
  const filled = counts.map((n, i) => (n > 0 ? i : -1)).filter((i) => i >= 0);
  if (!cur) return counts[2] > 0 ? { col: 2, row: 0 } : filled.length ? { col: filled[0], row: 0 } : { col: -1, row: 0 };
  if (cur.col === -1) return dir === "down" && filled.length ? { col: filled[0], row: 0 } : cur;
  if (!counts[cur.col]) return moveSel(counts, null, dir);
  const row = Math.min(cur.row, counts[cur.col] - 1);
  if (dir === "down") return { col: cur.col, row: Math.min(row + 1, counts[cur.col] - 1) };
  if (dir === "up") return row === 0 ? { col: -1, row: 0 } : { col: cur.col, row: row - 1 };
  const next = dir === "right" ? filled.find((i) => i > cur.col) : [...filled].reverse().find((i) => i < cur.col);
  return next === undefined ? { col: cur.col, row } : { col: next, row: Math.min(row, counts[next] - 1) };
}

// where the card with this id sits now, as {col, row} over each column's card ids; null when it is gone
export function findSel(ids, id) {
  if (!id) return null;
  for (let col = 0; col < ids.length; col++) { const row = ids[col].indexOf(id); if (row >= 0) return { col, row }; }
  return null;
}

// clicking the board itself: the card selected last on this task while it is still there, else the lead
export const clickSel = (last, ids) => (last && last !== "@lead" && findSel(ids, last) ? last : "@lead");

// a button label split as [before, the key's letter, after, key shown apart]: the letter is marked, or the key is added
export function keyMark(label, key) {
  const i = key ? label.toLowerCase().indexOf(key.toLowerCase()) : -1;
  if (!key) return [label, "", "", ""];
  return i < 0 ? [label, "", "", key] : [label.slice(0, i), label[i], label.slice(i + 1), ""];
}

// archived and stopped tasks, newest first; closedAt is when task.sh closed it, else the last decision, else when it started
export function closedTasks(list) {
  const last = (t) => [...(t.lead?.decisions ?? []), ...(t.cards ?? []).flatMap((c) => c.decisions ?? [])].map((d) => d.at).sort().pop() ?? "";
  return (list ?? []).filter((t) => t.state === "closed" || t.state === "stopped").map((t) => ({ ...t, closedAt: t.closed ?? (last(t) || t.created) ?? "" }))
    .sort((a, b) => b.closedAt.localeCompare(a.closedAt));
}

// what the owner decided on a card, one line each, oldest first
export function decisionLines(card) {
  return (card?.decisions ?? []).map((d) => {
    const m = String(d.answer).match(/^(approved|declined)(?:: (.*))?$/);
    return m ? `${d.kind}: ${m[1]}${m[2] ? `, ${m[2]}` : ""}` : `Q: ${headline(d.text)} → ${d.answer}`;
  });
}

// a question gate's questions (kuchbhi#1469): how many wait, of how many, and the index of the first that waits;
// null for a gate without questions
export function questionsLeft(g) {
  const qs = g?.questions;
  if (!Array.isArray(qs) || !qs.length) return null;
  const open = qs.map((q, i) => (q.pick == null ? i : -1)).filter((i) => i >= 0);
  return { left: open.length, total: qs.length, next: open.length ? open[0] : -1 };
}

// the task command that answers a gate: one question by its index (typed text goes to the first that waits), or the
// whole gate when it has no questions. --at names the gate the owner saw, so a stale tap never answers a newer one
export function answerArgs(task, card, g, text, i) {
  const ql = questionsLeft(g);
  if (!ql) return ["answer", task, card, text];
  return ["answer", task, card, "--q", String((i ?? ql.next) + 1), "--at", g.at, text];
}
