# Task board on the phone

The Herdr mobile app does not show mods, so the task board has a phone page: `server.mjs` serves
`page.html` from this Mac. NPM on the homelab fronts it as `https://tasks.homelab.codeunbound.dev`,
which is reachable at home and over the tailnet. The server only accepts the NPM proxy and this Mac
as peers. Every request needs a session from a passphrase.

## Set up once

1. Store a passphrase hash (at least 12 characters, typed on stdin):
   `node ~/.config/herdr-app/mods/task-board/web/server.mjs set-pass`
2. Start it with launchd:
   `cp com.vasusheoran.task-board-web.plist ~/Library/LaunchAgents/ && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.vasusheoran.task-board-web.plist`
3. In the homelab repo, render the NPM host and DNS: `scripts/render-domain.sh all`, then `--apply`.
4. On the phone, open the address, sign in, and use Safari's Share > Add to Home Screen.

Log: `~/Library/Logs/task-board-web.log`. Restart after a change: `launchctl kickstart -k gui/$(id -u)/com.vasusheoran.task-board-web`.

## What the phone can and cannot do

It can approve, decline, answer, send, ask for status, read a session's latest output, open files the
gate links to (under `~/workspace` and `~/handoffs` only), and start a task. It cannot stop or
close a task, and it cannot type into a session. To type, copy the session name and search for it
in Herdr. The rules live in `guard.js`; the tests are `guard.test.js` and `server.test.js`.
