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
2. Set Edge Function secrets `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `TODO_APP_URL` (deployed web URL), and `TODO_APP_ORIGIN` (its origin). The deployed GitHub Pages URL and origin are the defaults when those two public settings are omitted. Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` server-side. Never put service keys or Slack secrets in frontend files.
3. Deploy `supabase/functions/slack-todo` with `verify_jwt = false` as specified in `supabase/config.toml`. The handler verifies Slack HMAC signatures and their age; app calls separately validate the Supabase session. CORS permits the configured web origin and Tauri origins.
4. In workspace settings, open **Slack connection**. Configure the Slack workspace ID and private channel ID, then map each app member to that member's Slack ID. Only the workspace owner can change these mappings.
5. Test **Create To Do** on a Slack message. Its modal must open before any task is created, permit title editing, and save the source message link. The same server moderation rules apply. **Link to Existing To Do** accepts an existing shared task's ID from its app URL. Source-channel permissions are unchanged.
6. Test starting an optional discussion from an accepted shared task. It posts only the task name and app link, saves the canonical thread URL, and keeps supporting links separate. No conversation contents, comments, previews, reply counts, or unread counts are imported. If Slack delivery is ambiguous, the task keeps a privacy lock; **Recover pending Slack discussion** lets a user link the posted message or release the reservation after checking the channel.

No automatic task-change notifications or shift summaries are enabled. Attention requests, Inbox proposals, and Monday Review appear contextually in the app. Live Slack delivery and real EA sign-in still require deployment, credentials, and the invited account; fixtures do not substitute for those acceptance checks.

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

Open **From Granola** in the task pane. Suggestions are reviewed before becoming tasks:

- **Sync with Granola** reads summarized notes from the last 14 days through the authenticated `granola-suggestions` Edge Function. Enter your personal Granola API key and the names used for you in notes. The key stays in memory for the current app session and is forwarded over HTTPS to the proxy and Granola; it is never written to storage.
- Granola API keys require Business or Enterprise. Create one in Granola → Settings → Connectors → API keys with Personal notes read access. [Official API instructions](https://docs.granola.ai/help-center/sharing/integrations/granola-api).
- Extraction includes explicitly named assignments and bullets under your name. It deliberately skips ambiguous ownership and checked-off actions, so review full notes for omitted items. It uses summaries, not live transcription.
- **Paste action items** works without an API key. Paste your own items, one per line, with an optional meeting title and note URL.
- Exact matches against your tasks in every category, Later, and completed archives are blocked. Word-overlap matches are flagged for review; this is heuristic matching and can miss paraphrases. Dismiss or edit those suggestions, or deliberately add a separate task.
- Acceptance checks duplicates again and creates a private task owned by you, with the meeting source link attached. Reviewed/dismissed suggestions are stored locally per signed-in account and are not shown again on repeat imports of the same item. Accepted tasks use normal Supabase sync. The suggestion inbox itself does not sync between devices.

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
