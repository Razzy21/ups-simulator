# Data retention (step 30)

| What | Where | How long |
|---|---|---|
| Runs: scenario id, settings, the list of actions taken, day, status, score | SQLite file `data/ups.sqlite3` (`UPS_DB_PATH`) | Deleted after **7 days** without activity (`UPS_RUN_TTL_MINUTES`, default 10080), or on `DELETE /api/runs/{id}` |
| Stored runs overall | SQLite file | At most **500** (`UPS_MAX_RUNS`); least recently used runs are deleted first |
| Saved projects: name, scenario id, settings | SQLite file | Until someone deletes them (at most 200) |
| User-made scenarios (whatever the user typed into the builder) | SQLite file | Until someone deletes them (at most 100) |
| Live runs | Server memory (a cache) | Until the server restarts; rebuilt from the database on demand |
| Which runs belong to this browser | The browser's `localStorage` (`upsRuns`, run ids only) | Until the user clears site data |
| Client address (for rate limiting) | Server memory | About one minute (sliding window) |
| Access token, if enabled | Environment variable on the server | Not stored by the app; the browser keeps it in `sessionStorage` until the tab closes |
| Scenario files | `scenarios/` in the repo | Part of the code |

- The same information is shown to students inside the app on the **Privacy & data** page, and runs can be deleted from **My runs**.
- No accounts, names or emails are collected. Runs are anonymous and identified only by a random 128-bit id. A project name is whatever the player types, so ask players not to type personal data.
- There is no endpoint that lists every run: `GET /api/runs` only returns runs whose ids the caller already has.
- To keep nothing on disk (for example a public demo), set `UPS_DB_PATH=:memory:`; runs are then lost on restart, as before.
- The same text is served to the UI from `GET /api/meta`, so the screen and this document cannot drift apart.
- Web-server or hosting-provider logs are outside the app's control. When hosting is chosen, check what request logs that platform keeps and add it here.


## Backups kept by the browser

Free hosting can wipe the server's database when the service sleeps or redeploys. Each browser
therefore keeps a small backup of its own runs in localStorage: the scenario id, the settings and
the list of actions (days advanced and options chosen). No personal data is in it. When the server
no longer knows a run, the client sends this backup to `POST /api/runs/restore`, which replays it.
Runs are deterministic, so the same run comes back under the same id. Deleting a run on My runs
also deletes its backup.
