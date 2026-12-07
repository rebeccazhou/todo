# Todo

A minimal weekly task list shared by the web app and Tauri Mac wrapper, with individual Supabase accounts, workspace membership, private tasks, and optional EA collaboration.

## Workspace setup and release

Release **v0.1.8** deploys the shared workspace and refined minimal UI to [the web app](https://rebeccazhou.github.io/todo/) and the Mac updater. Existing tasks remain private. The migration retains a recovery snapshot in the non-exposed `todo_private.todos_before_workspace` table.

For a fresh installation, run `supabase/schema.sql`, create the owner's Supabase Auth account, and then apply `supabase/migrations/20261202161450_executive_workspace.sql`. Sign in by email (the existing `rz` alias still works). If there are no existing tasks or preferences, choose **Create workspace** after signing in. Additional accounts join through address-bound invitation links; workspace administration is restricted to the owner.

For the existing installation, coordinate the migration with the web release and replacement Mac build. **Old clients cannot write after this migration:** their full-list upsert/delete protocol is deliberately disabled. Close old clients and preserve any unsynced work before the cutover. Build and distribute the updated Mac wrapper, then migrate and switch both clients together. Do not publish the new frontend against the old schema.

The migration preserves task IDs, text, category values, creator attribution, manual order, completion records, and timestamps. All existing tasks remain **private**. The three specified categories are archived, and their tasks remain accessible through the all-category weekly list and task details. Custom category names were previously stored only on each device. The deployment restores the original Mac category names and order; **Restore local category names** remains available in settings.

New tasks default to **shared**. The visibility control is in task details. Use **Share selected private tasks** in workspace settings for a deliberate bulk migration; this shares their notes, links, and history as well. Private tasks must be shared in a separate action before delegation or Slack use.

The original unscheduled “Later” section differs from the requested “Next Week” concept. Unfinished Later tasks migrate to **Backlog**, creating no new weekly commitments. Completed rows retain their existing period, and every original scheduling value is retained in `legacy_period` for recovery.

Invite an assistant from workspace settings, copy the invitation link, and send it to the invited email address. Links expire after seven days, are single-use, and can be revoked. Set the deployed **Web app URL** first when inviting from the Mac wrapper. The assistant can create her own account through the link, confirm her email if required by Supabase, and return to the invitation to sign in. Removing a member immediately removes data/API access while retaining shared tasks and activity.

Both clients use the same frontend files and Supabase database. The Mac wrapper uses Tauri’s opener plugin so supporting links and Slack discussions open in the default browser. Tasks are updated individually using checked RPCs and optimistic concurrency; conflicting edits can be reviewed without overwriting a colleague's other changes. Task data is no longer cached in shared local storage. View preferences are stored per authenticated account. Monday rollover runs on open, focus, and visible minute polling using the workspace's IANA timezone. Missed weeks and repeated calls are safe; unfinished prior commitments remain in Monday Review until explicitly addressed.

## Slack setup

1. Create a Slack app using `supabase/slack-app-manifest.json`, install it in your Slack workspace, and add its bot to the designated private channel. A bot cannot post into an existing human-to-human DM; use a private channel containing the owner, EA, and bot. See [Slack's chat.postMessage documentation](https://docs.slack.dev/reference/methods/chat.postMessage/).
2. Set Edge Function secrets `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `TODO_APP_URL` (deployed web URL), and `TODO_APP_ORIGIN` (its origin). Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` server-side. Never put service keys or Slack secrets in frontend files.
3. Deploy `supabase/functions/slack-todo` with `verify_jwt = false` as specified in `supabase/config.toml`. The handler verifies Slack HMAC signatures and their age; app calls separately validate the Supabase session. CORS permits the configured web origin and Tauri origins.
4. In workspace settings, open **Slack connection**. Configure the Slack workspace ID and private channel ID, then map each app member to that member's Slack ID. Only the workspace owner can change these mappings.
5. Test **Create To Do** on a Slack message. Its modal must open before any task is created, permit title editing, and save the source message link. The same server moderation rules apply. **Link to Existing To Do** accepts an existing shared task's ID from its app URL. Source-channel permissions are unchanged.
6. Apply `20261202211813_automatic_slack_task_posts.sql`, deploy the updated `slack-todo` function including `slack-posts.ts`, and enable `slack_connections.notifications` for the configured workspace. Each new accepted shared task gets a durable private outbox job. Database triggers cover web, Mac, Granola acceptance, and Slack shortcuts. Cron dispatches pending jobs every five seconds; the worker verifies its one-time dispatch capability, bot workspace, and private channel, then creates one task post or updates the same parent. Posts include assignee, due date when set, status, timing, category, creator, notes, attention details, supporting links, and the app link. Notes over 18,000 characters continue in the app. Existing task backlogs are not automatically posted. Opening a task's drawer reveals **Slack thread**.
7. Making an automatically posted task private clears its app discussion link and queues redaction of the bot-written task details; human thread replies are preserved. Private tasks and unapproved proposals do not post. Internal posting leases preserve task edit timestamps. Retries update the known parent; an ambiguous first delivery keeps the privacy lock and requires **Recover pending Slack discussion** rather than risking duplicate posts. The durable queue and worker leases are inaccessible to browser roles. Older manually linked discussions keep their existing unlink controls.
8. Optional personal unread indicators require adding the **user** scope `groups:history`, a new Slack authorization by that member, and the resulting user OAuth token saved in the Edge Function secret `SLACK_USER_TOKEN`. This is separate from the bot token. For multiple members, use `SLACK_USER_TOKENS`, a JSON object keyed by `team_id:slack_user_id`. The server checks each token's actual user and team against the signed-in member's mapping before reading anything. It queries only discussions on accessible shared tasks in the configured private channel and returns only unread booleans, never message content. Missing personal read state stays unknown and shows no badge. Task rows poll while the app is visible, with a refresh on return from Slack; opening a link does not mark a thread read in To Do. No message history or read cursors are stored.

Edits update the original task post instead of adding channel messages or shift summaries. Slack replies remain in Slack. Attention requests, Inbox proposals, and Monday Review also remain available in the app. Each EA still needs a workspace invitation and Slack identity mapping; fixtures do not substitute for her real sign-in.

## Workspace verification

```bash
npm run test:workspace
npx deno test tests/slack-security.test.ts
npx deno check supabase/functions/slack-todo/index.ts
npm run build
npx tauri build --debug --no-bundle
```

Database regression files: `tests/migration-preservation.sql`, `tests/workspace.sql`, and `tests/invitations-slack.sql`. In a test database or a **single rollback-only transaction**, capture `create temp table original_todos as select * from public.todos`, apply the migration, run those three files in that order, and `ROLLBACK`. Never commit these fixtures. They test original data preservation, RLS, private history, moderation, stale-edit detection, Monday rollover, revocation, email-bound invitations, Slack identity checks, source links, duplicate submission, and privacy during posting.

Browser fixture checks use the Playwright CLI against the local HTTP server, with no real accounts or messages. Run `tests/browser-fixture.js`, then `tests/browser-check.js`; reload the fixture before `tests/browser-drag-conflict.js`. They cover the original quick-add flow, completion undo, keyboard statuses, links, owner views, manual order, board/list drag, conflict resolution, mobile layout, and dark mode. Visual outputs are in the ignored `output/playwright/` folder.

## Run locally

```bash
python3 -m http.server 8000
```

Then open `http://127.0.0.1:8000`.

## Mac app

This repo includes a Tauri wrapper for building `Todo.app`.

```bash
npm install
npm run tauri dev
```

Build a local app bundle and DMG:

```bash
npm run tauri build
```

Build output:

- `src-tauri/target/release/bundle/macos/Todo.app`
- `src-tauri/target/release/bundle/dmg/Todo_0.1.8_aarch64.dmg`

## Mac app updates

The Mac app uses Tauri's updater plugin. Install the updater-enabled app once from the DMG, then future released versions can update in place.

The updater signing key lives outside the repo:

- Private key: `~/.tauri/todo-updater.key`
- Public key: `~/.tauri/todo-updater.key.pub`

Back up the private key. If it is lost, existing installed apps cannot trust future updates.

To build signed updater artifacts locally:

```bash
npm run tauri:build:signed
```

For GitHub releases, add this repository secret:

- `TAURI_SIGNING_PRIVATE_KEY`: contents of `~/.tauri/todo-updater.key`

Then bump `version` in `src-tauri/tauri.conf.json`, push the change, and run the `Release Mac App` workflow. The workflow publishes the DMG, updater `.tar.gz`, signature, and `latest.json`. The app checks:

```text
https://github.com/rebeccazhou/todo/releases/latest/download/latest.json
```

## Granola action-item suggestions

Open **Granola** in the sidebar. Suggestions appear in a full review tab before becoming tasks; the count shows pending suggestions, and a dot marks unseen arrivals. Opening the queue clears the dot while preserving the pending count.

- **To review** contains editable suggestions with a proposed category, timing, **Accept**, and **Clear**. Category guesses use the meeting title, action text, and similar existing tasks, with the most-used active category as a fallback. They are local heuristics; category and timing changes are retained until you accept or clear the item.
- **Reviewed** keeps accepted and cleared suggestions. Cleared items can be restored. Repeated imports/syncs do not reintroduce accepted or cleared source items.
- Hourly sync runs while Todo is open, with a due check on startup, focus/wake, and restored connectivity. **Connection & sync** can pause it; **Sync now** remains available. Last-success and last-attempt times are kept per account to avoid repeated checks on every focus or restart. Failed automatic checks wait at least 15 minutes before retrying. This does not run while the app is quit.

- **Sync with Granola** reads summarized notes from the last 14 days through the authenticated `granola-suggestions` Edge Function. Enter your personal Granola API key and the names used for you in notes. In the Mac app, **Save key** stores it in macOS Keychain and restores it after quitting or restarting. **Clear key** removes the saved credential. Checking meetings also saves a newly entered key; missing names and failed requests retain it. The key is associated with your Todo login, stays masked in the form, and is never written to local storage or the Todo database. It is forwarded over HTTPS to the proxy and Granola when checking meetings. Browser sessions keep the key in memory and do not support Keychain persistence.
- Granola API keys require Business or Enterprise. Create one in Granola → Settings → Connectors → API keys with Personal notes read access. [Official API instructions](https://docs.granola.ai/help-center/sharing/integrations/granola-api).
- Extraction includes named assignments, bullets under your name, and unassigned Next Steps or Action Items for review. It retains the supporting paragraphs and nested context in task notes. Explicit other owners, first-person inference, and checked-off actions are skipped. Accept as mine claims an unassigned suggestion; acceptance remains explicit. The importer reads summaries, so review the full notes for anything omitted there.
- **Paste action items** works without an API key. Paste your own items, one per line, with an optional meeting title and note URL.
- Exact matches against your tasks in every category, Later, and completed archives are blocked. Word-overlap matches are flagged for review; this is heuristic matching and can miss paraphrases. Dismiss or edit those suggestions, or deliberately add a separate task.
- Acceptance checks duplicates again and creates a task owned by you with the meeting source link attached. Suggestions default to Shared; the Shared / Private toggle is available before Accept and is retained while reviewing. Shared accepted tasks post to Slack automatically when posting is enabled. A suggestion moves to Reviewed only after the task is saved; a failed save leaves a retry action in the queue. Reviewed/dismissed suggestions are stored locally per signed-in account. Accepted tasks use normal Supabase sync. The suggestion inbox itself does not sync between devices.

The Edge Function source is `supabase/functions/granola-suggestions/index.ts`; its shared extraction code is `granola.js`. It validates the Todo session before calling Granola. Deploy with the connected Supabase tools, bundling `granola.js` alongside `index.ts` and changing its import to `./granola.js`, with JWT verification enabled.

```bash
npm run test:granola
npm run build
```

## Local sample preview

Run `npm run preview`, then open [localhost:1421](http://127.0.0.1:1421). It uses the implemented UI with local sample data; external services are disabled. The sample adapter is excluded from the production build.


## EA guide

The shareable onboarding handbook is at https://rebeccazhou.github.io/todo/guide.html and is linked from Workspace settings. It presents account access, ownership, approvals, weekly planning, and task details as complete instructions in reading order, with an interactive example task and a print layout. It never connects to workspace data.

The task pane fills the available window width; board columns expand with it while the category rail and list typography retain their original sizing.

Completed tasks remain in their weekly section and board column for fourteen elapsed days after completion, then appear in a collapsed Archive. Archiving retains the original task, notes, links, and activity. Choose another status in Archive to reopen it. Older imported completions without a timestamp remain archived.
