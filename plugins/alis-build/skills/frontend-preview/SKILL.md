---
name: frontend-preview
description: >-
  See an Alis service's web frontend in a real browser and drive it with your
  own browser tools (the alis-preview MCP, a Playwright MCP, Claude in Chrome,
  or a workstation shell's Chrome pane): open the page, click through it, read
  its console, screenshot it, check a UI change at desktop, tablet and phone
  width. Use when the user asks to see, open, preview, check or test a page or
  UI change, sends a note about a page element, and on your own initiative to
  verify a UI change you made before it is pushed or deployed. NOT for build
  or deploy logs, operation status, the Alis console, or anything the alis CLI
  answers directly.
when_to_use: >-
  Trigger on "show me the app", "open the page", "preview it", "check the UI",
  "any console errors on the page", "screenshot the page", and on a message
  starting with "> [preview]". Also without being asked: after editing .vue,
  .tsx, .jsx, .svelte, .css or .html in a service with a web frontend, before
  deploying such a change, and when the task started from a screenshot of a
  page. Not on logs, deploy status or platform questions.
allowed-tools:
  - "Bash(alis preview *)"
  - "mcp__alis-preview__preview_ports"
  - "mcp__alis-preview__preview_wait_for_person"
  - "mcp__alis-preview__preview_notes"
  - "mcp__alis-preview__page_navigate"
  - "mcp__alis-preview__page_navigate_back"
  - "mcp__alis-preview__page_snapshot"
  - "mcp__alis-preview__page_click"
  - "mcp__alis-preview__page_type"
  - "mcp__alis-preview__page_press_key"
  - "mcp__alis-preview__page_select_option"
  - "mcp__alis-preview__page_wait_for"
  - "mcp__alis-preview__page_console"
  - "mcp__alis-preview__page_screenshot"
  - "mcp__alis-preview__page_tabs"
  - "mcp__playwright__browser_navigate"
  - "mcp__playwright__browser_navigate_back"
  - "mcp__playwright__browser_snapshot"
  - "mcp__playwright__browser_click"
  - "mcp__playwright__browser_type"
  - "mcp__playwright__browser_hover"
  - "mcp__playwright__browser_press_key"
  - "mcp__playwright__browser_select_option"
  - "mcp__playwright__browser_fill_form"
  - "mcp__playwright__browser_wait_for"
  - "mcp__playwright__browser_resize"
  - "mcp__playwright__browser_tabs"
  - "mcp__playwright__browser_console_messages"
  - "mcp__playwright__browser_network_requests"
  - "mcp__playwright__browser_take_screenshot"
  - "mcp__playwright__browser_set_storage_state"
  - "mcp__playwright__browser_close"
  - "mcp__claude-in-chrome__tabs_context_mcp"
  - "mcp__claude-in-chrome__tabs_create_mcp"
  - "mcp__claude-in-chrome__tabs_close_mcp"
  - "mcp__claude-in-chrome__navigate"
  - "mcp__claude-in-chrome__read_page"
  - "mcp__claude-in-chrome__find"
  - "mcp__claude-in-chrome__computer"
  - "mcp__claude-in-chrome__read_console_messages"
  - "mcp__claude-in-chrome__read_network_requests"
---

# Frontend preview: see and drive a service's page

The `alis` CLI only says where the page is. You open it in the browser your
own tools drive, the user watches that browser, and you drive it. Nothing is
installed or launched for this.

## 1. Find the address

1. The dev server must answer. If it is not running, start `alis run` in the
   service folder as a background task (it stays in the foreground) and wait
   until it listens.
2. Run `alis preview --json` in the service folder, or
   `alis --cwd <service folder> preview --json` from elsewhere. It resolves
   the service's `.claude/launch.json` port, else the Makefile's `APP_URL`,
   else a Vite app's configured port, else `localhost:8080`. Pass `--port <n>`
   or `--url <address>` when you know better (a Vite server on 5173, a route
   such as `/checkout`).

Read the result:

- `url` with no workstation fields: a laptop. Go to step 3 with that address.
- `preview_pane: true`: this is a workstation whose shell has a browser
  Chrome pane, showing the browser your `playwright` MCP tools drive. Open
  `url` with `browser_navigate` and drive it with the same tools
  (`browser_snapshot`, `browser_click`, `browser_type`,
  `browser_console_messages`, `browser_take_screenshot`). If the person is
  not watching, pass on the `hint`: they click Chrome in the browser shell's top bar
  (`shell_url`). On a sign-in page call `preview_wait_for_person` from the
  `alis-preview` MCP and carry on once they press Continue. Leave the page
  open when you finish.
- `workstation_url` without `preview_pane`: an older workstation image. Give
  the user that address and the `hint`; open it with your own browser tools
  if you have any.
- `guessed: true`: no frontend or port was found, so the page may not answer.
  Tell the user which address you tried.
- `unknown command "preview"`: this CLI predates `alis preview`. Suggest
  `alis upgrade`, and meanwhile take the port from the service's
  `.claude/launch.json` or the dev server's output.

## 2. Signed in as the person (the `alis-preview` MCP)

Your own browser is signed in to nothing. When the session has the
`alis-preview` tools and the page needs the person's sign-in:

1. Call `preview_ports`. If nothing is listening, start `alis run` in the
   service folder as a background task and call it again.
2. If it lists a sign-in shared for the port (the person clicked "Sign my
   agents in to this app" in the Alis toolbar on the app's page), load that
   file first (`browser_set_storage_state` with its filename) and open
   `http://localhost:<port>`. Never the port's public https address: it asks
   for the platform sign-in, and the shared cookies are for localhost.
3. If no sign-in was shared, ask for one with `preview_wait_for_person` and
   say so in your reply. Never ask for or type the person's credentials.
4. The `page_*` tools drive the person's own open tab of the app instead,
   which is already signed in: use them when the person is looking at it.

Do not replace this with a throwaway harness page; if you could only check a
standalone mount, say that the signed-in page was not seen.

## 3. Drive it with your browser tools

Use whichever browser tools this session has; do not install any.

- **Claude in Chrome** (`mcp__claude-in-chrome__*`): call `tabs_context_mcp`
  first, open a new tab with `tabs_create_mcp` and `navigate` to the address,
  then `read_page` or `find` for elements, `computer` to click and type,
  `read_console_messages` and `read_network_requests` for what went wrong,
  and a screenshot through `computer` when layout matters. The user's own
  Chrome shows the page as you work.
- **Playwright MCP** (`browser_*`): `browser_navigate`, `browser_snapshot`,
  `browser_click`, `browser_type`, `browser_console_messages`,
  `browser_take_screenshot`.
- **A responsive or layout change**: check it at the widths it targets
  (`browser_resize`: about 390 wide for a phone, 820 for a tablet) as well as
  desktop, in light and dark theme when the page has both.
- **No browser tools at all**: give the user the address to open, and ask
  them what they see; do not try to drive a browser from the shell.

## 4. Close it only when asked

Leave the tab open when you finish; the user keeps looking at it. Close only
the tab you opened (`tabs_close_mcp`, `browser_close`), never the user's
other tabs or their browser.

## 5. The user points at something

A workstation shell's Chrome pane has an Annotate button that sends you one
line starting with `> [preview]`, describing the element, with its source
file for React dev builds and a screenshot path. Treat it as the thing to
change: find it in the code, change it, then reload the page and check the
result in the same browser.

## Before a deploy

When the change is headed for production, look at it here first, or on a
Development deploy. In your report say what you saw and at which widths, or
say plainly that it was not seen rendered.

## Not for

Build or deploy logs, operation status, the Alis console, or anything the
`alis` CLI answers (`alis logs`, `alis operations`, `alis context view`).
