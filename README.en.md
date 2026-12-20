# wikijs-agent-memory

English · [Русский](README.md)

[![CI](https://github.com/dmtr-io/wikijs-agent-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/dmtr-io/wikijs-agent-memory/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 24+](https://img.shields.io/badge/node-24%2B-blue.svg)](package.json)

`wikijs-agent-memory` gives an agent access to Wiki.js over GraphQL. It searches and reads pages and, when writes are enabled, can create, edit, move and restore them, keep notes, track tasks and maintain a defect backlog.

Read-only by default. Writes are enabled with `WIKIJS_WRITE=1` and are limited to the namespaces in `WIKIJS_WRITE_PREFIX` (`Память` by default). The server runs over stdio or Streamable HTTP (`/mcp`) with a separate bearer token. There is no built-in TLS, so HTTP with writes is only for a trusted network or behind an HTTPS proxy. This is not an official Wiki.js product and does not replace wiki permissions, backups or token management.

## Quick start

You need Node.js 24 or newer and a Wiki.js instance with a reachable GraphQL API. The token must be allowed to read pages and, for writes, have the required permissions in the wiki. Installing into DSH, the ACL helpers and Windows autostart only work on Windows; the server and HTTP transport themselves are plain Node.js.

```powershell
npm ci
npm run build
```

Put the token in `~/.wikijs-agent-memory/token` (`%USERPROFILE%\.wikijs-agent-memory\token` on Windows), or pass its value in `WIKIJS_TOKEN`. Set `WIKIJS_TOKEN_FILE` to use a different path. The file is re-read on every request, so a new token takes effect without restarting a stdio server.

```powershell
$env:WIKIJS_URL = 'https://wiki.example.com/graphql'
$env:WIKIJS_TOKEN_FILE = "$HOME\.wikijs-agent-memory\token"
npm start
```

`WIKIJS_URL` accepts either the full GraphQL endpoint or the wiki's base URL; the server adds `/graphql` when needed. The default is `http://localhost:3000/graphql`.

## Read-only tools

| Tool | Arguments | What it does |
|---|---|---|
| `wiki_tree` | `root?` | Hierarchy of published pages with exact paths. |
| `wiki_search` | `query`, `limit?`, `offset?`, `root?` | Searches titles, paths, descriptions, tags and content. Supports quoted phrases, `OR` and `\|`, `-exclude`, and the `tag:` and `path:` filters. BM25 ranking, spelling hints and synonyms. |
| `wiki_read` | `path` or `id`, `max_chars?`, `offset?`, `section?`, `outline?` | Markdown of a page or section, paginated by offset. The outline is always available in `structuredContent.outline`. |
| `wiki_read_many` | `paths`, `max_chars?` | Up to 20 pages per call. A failure on one page does not cancel the rest. |
| `wiki_recent` | `limit?`, `since?`, `root?` | Recently updated pages. |
| `wiki_tags` | `tag?`, `root?` | Tags with page counts, or pages carrying a given tag. |
| `wiki_links` | `path` or `id` | Outgoing and incoming links. Code blocks, images and anchors do not count as links. |
| `wiki_related` | `path` or `id`, `limit?` | Related pages by links, shared tags and section. |
| `wiki_status` | — | Version, locale, wiki availability, cache and index state, knowledge diagnostics, write mode. |
| `wiki_audit` | `stale_days?`, `root?` | Broken links, orphans, untagged, stale and empty pages, duplicate titles. |
| `wiki_history` | `path` or `id`, `limit?`, `page?` | Saved page versions from Wiki.js. |
| `wiki_diff` | `path` or `id`, `from?`, `to?`, `context?`, `max_lines?` | Line-by-line unified diff between versions or against the current text. |
| `wiki_knowledge_search` | `query?`, `domain?`, `kind?`, `status?`, `limit?`, `offset?` | Searches compact metadata of `knowledge-card/v1` cards in `Память/Рецепты`: id, title, summary, aliases and body. Returns metadata only, without the card body or code. |
| `wiki_knowledge_get` | `id`, `section?`, `offset?`, `max_chars?` | Reads an exact `knowledge-card/v1` card: metadata plus the Markdown body or a section, windowed with an explicit truncation flag. |
| `wiki_knowledge_related` | `id`, `limit?` | Compact links from the `Связанные` and `Альтернативы` sections that resolve to cards; unresolved links are marked `missing`, with a same-domain fallback. |
| `wiki_code_outline` | `corpus`, `archive`, `module?` | Metadata only for a cold `source-shard/v1` archive: modules, symbols, original line ranges and shard links. No BSL. |
| `wiki_code_search` | `query?`, `corpus?`, `archive?`, `module?`, `limit?`, `offset?` | Searches symbol names and metadata in cold shards; results never include BSL text. |
| `wiki_code_read` | `corpus`, `archive`, `module`, `symbol?` or `from_line?`+`to_line?`, `max_lines?`, `max_chars?` | Exact line reading: active version pointer → manifest → only the needed shards → line-number and SHA-256 verification. Returns only the requested range. |

Every tool declares an `outputSchema` and returns `structuredContent` alongside the text. The optional `locale` argument reads another Wiki.js locale; each locale has its own cache and index file.

### Search tips

- Multiple words such as `backup restore` are all required, except stop words, which are dropped.
- A quoted phrase (`"restore database"`) is matched verbatim, without stemming.
- `backup OR restore` accepts either term; `backup -postgresql` excludes pages containing `postgresql`.
- `tag:docs backup` matches a whole tag case-insensitively (with several `tag:` filters, all must match); `path:docs/guide backup` filters by published path prefix.

### Knowledge and cold code

`wiki_knowledge_search`, `wiki_knowledge_get` and `wiki_knowledge_related` read only `knowledge-card/v1` cards at `Память/Рецепты/<domain>/<slug>` with flat YAML front matter (`schema`, `id`, `title`, `kind`, `status`, `domain`, `summary`, `aliases`). Service pages (`Индекс`, `Шаблон`) and pages with another schema are not cards; malformed YAML does not crash the server and stays visible in `wiki_status.knowledge`. Search normalizes case and `ё/е`, builds a compact bounded in-memory index and rebuilds it from Wiki after restart; `get` always reads the requested page fresh. Errors carry a structured `error.code` (`INVALID_ARGUMENT`, `KNOWLEDGE_NOT_FOUND`, `KNOWLEDGE_INVALID`, `SECTION_NOT_FOUND`, etc.).

`wiki_code_outline`, `wiki_code_search` and `wiki_code_read` read cold evidence under the `source-shard/v1` contract: the active version pointer is `Память/Код/<corpus>/Индекс` (verified fresh by `updated_at`), the manifest is `Память/Код/<corpus>/<version>/<archive>/Манифест` (JSON or YAML in a fenced block with `schema: source-shard/v1`), and shards are pages whose lines start with the original line number `NNNNNN|text`. The manifest lists modules, symbols, line ranges and SHA-256 hashes; reading verifies every fetched shard's prefixes and SHA-256, joins a symbol across shard boundaries and never returns a partially truncated range as complete. Immutable manifests and shards use a bounded LRU (shards: 256 entries / 32 MiB; manifests: 128 / 16 MiB) and concurrent misses are coalesced with single-flight. The machine subtree `Память/Код` is excluded from full prefetch and legacy `wiki_search`/`wiki_audit`/`wiki_related`/`wiki_links`, but remains readable through `wiki_read(path)` and `wiki_tree`; the new tools are always read-only.

The authoritative `source-shard/v1` manifest format is published on the Wiki page `Память/Код/Индекс`; until live pages exist the tools are verified on synthetic fixtures. An unknown `schema` returns `SCHEMA_UNSUPPORTED`, a corrupted shard returns `INTEGRITY_ERROR`, a missing version/symbol/shard returns `NOT_FOUND`, and an ambiguous symbol name returns `AMBIGUOUS_SYMBOL`.

## MCP resources and prompts

- `wikijs://tree` — the published page tree as Markdown.
- `wikijs://page/{path}` — page Markdown; the path is encoded as a single segment with `encodeURIComponent`.
- Path completion returns up to 20 published paths.
- Prompts `wiki_answer(question)`, `wiki_summary(path)`, `wiki_compare(first, second, focus?)` do not read the wiki themselves; they only build instructions for the client.

## Write mode and tasks

Without `WIKIJS_WRITE=1`, no write tools are registered. With it, eleven tools are added to the eighteen read-only ones, for 29 in total.

| Tool | Arguments | What it does |
|---|---|---|
| `wiki_create` | `path`, `title`, `content`, `locale?`, `description?`, `tags?`, `publish?` | Creates a page only inside allowed namespaces. It is a draft by default; `publish=true` publishes it. Never overwrites an existing page. |
| `wiki_update` | `path`, `expected_updated_at`, `locale?`, `title?`, `content?`, `description?`, `tags?`, `publish?` | Changes the title, full text, description, full tag list or publication state. Path and locale stay as they are. |
| `wiki_append` | `path`, `text`, `locale?`, `separator?`, `expected_updated_at?` | Appends text to the end while keeping metadata and publication state. |
| `wiki_move` | `path`, `new_path`, `expected_updated_at`, `locale?`, `new_locale?` | Moves a page or renames its path through `pages.move`. The title is changed separately with `wiki_update`. |
| `wiki_delete` | `path`, `expected_updated_at`, `confirm: true`, `locale?` | Deletes a page through `pages.delete`, only when `expected_updated_at` is exact and confirmation is explicit. Deletion is irreversible on the wiki side; a local backup is saved first. |
| `wiki_restore` | `path`, `version_id`, `expected_updated_at`, `locale?` | Restores only the Markdown text of a version from history. Title, description, tags and publication state stay current. |
| `wiki_task_create` | `title`, `body?`, `priority?`, `depends_on?`, `links?`, `slug?`, `locale?` | Creates a published task with front matter. |
| `wiki_task_list` | `status?`, `priority?`, `limit?`, `locale?` | Lists tasks, sorted by status, priority and date. |
| `wiki_task_claim` | `id`, `owner`, `lease_minutes?` | Takes a task: sets `in_progress`, records the owner and a lease. |
| `wiki_task_update` | `id`, `status?`, `priority?`, `owner?`, `lease_minutes?`, `body?`, `append_note?`, `expected_updated_at?`, `locale?` | Changes task fields and appends notes. |
| `wiki_task_complete` | `id`, `owner?`, `result?`, `locale?` | Completes a task, releases the lease and appends the result. |

### What to know about writes

- Paths are normalized. `..`, backslashes and empty segments are rejected.
- Pages can be created, edited, moved and deleted only inside namespaces from `WIKIJS_WRITE_PREFIX` (`Память` by default). `wiki_move` checks both paths.
- `wiki_update`, `wiki_move`, `wiki_delete` and `wiki_restore` require the `expected_updated_at` value from the latest read. If the page has changed since then, the call returns a conflict and writes nothing.
- Before every change — `update`, `append`, `move`, `restore`, `delete` or a task operation — the server saves `.md` and `.json` copies in `WIKIJS_BACKUP_DIR` (`backups` inside the package directory by default). Empty or failed calls do not create backups.
- `wiki_delete` cannot be undone on the wiki side. A page can only be restored by hand from the local backup.
- `wiki_restore` does not use Wiki.js's built-in `pages.restore`: in the version we tested it returns stale metadata and wipes the current tags. Instead the tool reads the requested version's text and writes it through `pages.update`, keeping the current title, description, tags and publication state.

Tasks are ordinary published Wiki.js pages with front matter: `id`, `title`, `status`, `priority`, `owner`, `lease_until`, `created`, `updated`, `depends_on` and `links`. They are normally created and updated through `wiki_task_*`, but the format helps if you open a task page by hand. The server only stores tasks; an agent or another external loop has to carry them out.

## Agent memory

With writes enabled, Wiki.js can serve as shared long-term memory: notes, decisions, tasks and a defect backlog live in the wiki and are reachable from any session or device that can access the server. The `Память` namespace already fits this use case: enable writes and keep the default prefix.

```powershell
$env:WIKIJS_WRITE = '1'
$env:WIKIJS_WRITE_PREFIX = 'Память'
$env:WIKIJS_TASKS_PREFIX = 'Память/Задачи'
npm start
```

Which sections to use is up to your agent; the server does not prescribe them. One option:

```text
Память/
  Заметки/demo/Архитектура   # durable facts and decisions for project demo
  Заметки/demo/Журнал        # short append-only work log
  Входящие/                  # unsorted ideas to move into a project later
  Задачи/                    # service pages for wiki_task_*
  Беклог/demo/               # one page per defect under its project folder
```

Tool calls below are written as `tool { arguments }`. In an MCP client these are just the tool's ordinary arguments.

### Reading

Start with the tree of the memory namespace or a search inside it, then read the page you need:

```text
wiki_tree { "root": "Память" }
wiki_search { "query": "архитектура demo", "root": "Память", "limit": 5 }
wiki_read { "path": "Память/Заметки/demo/Архитектура" }
```

`wiki_read` returns the page's `updatedAt`, which you will need for a safe edit. Long pages are easier to read by `section` or in `offset`/`max_chars` windows.

For the compact knowledge base, start with `wiki_knowledge_search` (card metadata only), then use `wiki_knowledge_get` for the card or section you need and `wiki_knowledge_related` to follow links. Read exact code evidence separately through `wiki_code_outline`, `wiki_code_search` and `wiki_code_read`; see “Knowledge and cold code” above for details.

### Creating and editing

New pages are drafts by default: they do not show up in ordinary reads or search. For memory pages, pass `"publish": true`.

```text
wiki_create {
  "path": "Память/Заметки/demo/Архитектура",
  "title": "demo: architecture and decisions",
  "content": "# demo architecture\n\n- Decision 2026-01-15: the HTTP transport listens on loopback only.\n- Open question: do we need a TLS proxy on the local network?\n",
  "description": "Long-term memory for project demo",
  "tags": ["память", "demo", "архитектура"],
  "publish": true
}
```

The path must be inside `WIKIJS_WRITE_PREFIX`, and `wiki_create` will not overwrite an existing page.

`wiki_append` adds text to the end while keeping metadata and publication state. To change the text, title, description, tags or publication state, re-read the page and pass its current `updatedAt` to `wiki_update`. Its `content` and `tags` fields replace the old values completely; on a version conflict nothing is written, so re-read the page and retry with the new `updated_at`.

`wiki_move` moves a note to another section or renames its path. `wiki_restore` brings back the text of an earlier version (its `version_id` is available from `wiki_history`) while keeping the current title, description, tags and publication state.

### Tasks and defect backlog

Tasks need no hand-written front matter: `wiki_task_create` creates one, `wiki_task_list` lists them, `wiki_task_claim` takes a task with an owner and a lease, `wiki_task_update` changes fields and appends notes, and `wiki_task_complete` finishes the task and releases the lease.

A handy convention for defects is `Память/Беклог/<project>/<kebab-slug>`: one page per defect, with `worth` (`yes`, `maybe` or `later`), `where` and `added` in the front matter, plus `fixed` after a fix. This is an agent convention; the server only checks the path and permissions.

### Example agent instructions

Feel free to paste this block into `AGENTS.md` or your client's system prompt:

```markdown
## Agent memory
- Long-term memory lives only in Wiki.js under `Память`; local notes do not replace it.
- Read: `wiki_tree(root="Память")`, `wiki_search` with `root="Память"` or `path:Память/...`, then `wiki_read`.
- Create: `wiki_create` inside `Память/...` with `publish: true`.
- Append: `wiki_append`; edit after a fresh `wiki_read` through `wiki_update`, passing its `updatedAt` as `expected_updated_at`.
- Keep tasks through `wiki_task_*`; on a version conflict re-read the page and retry.
- Never store tokens, passwords or other secrets in memory.
```

Writes must be enabled (`WIKIJS_WRITE=1`) and memory pages must be published (`publish: true`); otherwise a draft will not show up in search. The agent needs clear rules about what counts as memory and where it may write; `WIKIJS_WRITE_PREFIX` sets the boundary. Memory consists of ordinary wiki pages governed by your token's permissions, and local pre-change backups are plain text in `WIKIJS_BACKUP_DIR`, so secrets do not belong there. Plain HTTP without TLS is not suitable for memory traffic over an untrusted network.

## HTTP transport

```powershell
npm run http-token   # create the separate bearer token for /mcp
npm run http         # 127.0.0.1:8790, read-only
```

By default the server listens on `127.0.0.1:8790`:

- `POST/GET/DELETE http://127.0.0.1:8790/mcp` — Streamable HTTP. Requires `Authorization: Bearer <http token>`; a missing or wrong token gets `401`.
- `GET http://127.0.0.1:8790/health` — open status: name, version, transport, `readonly`/`write` mode, whether bearer auth is enabled and the current session count. No token values or paths here.

`npm run http-token` writes 32 random bytes in base64url to `~/.wikijs-agent-memory/http-token` (override the path with `WIKIJS_HTTP_TOKEN_FILE`). On Windows the file's permissions are narrowed to the current user, `SYSTEM` and `Administrators`. The token value is never printed; `-- --force` rotates it.

To write over HTTP, enable `WIKIJS_WRITE=1` in the HTTP server's own environment. The mode is shared by every client, so starting the server with writes and network access is a deliberate choice:

```powershell
$env:WIKIJS_WRITE = '1'
$env:WIKIJS_HTTP_HOST = '0.0.0.0'
$env:WIKIJS_HTTP_PORT = '8790'
npm run http
```

On startup the server prints its loopback address and the IPv4 addresses of the other interfaces. Remember to allow the incoming TCP port in your firewall. There is no built-in TLS: the bearer token and data travel over the network in clear text. HTTP with writes is therefore only acceptable on a trusted network or behind an HTTPS proxy; if you do not trust the network, keep listening on loopback.

Sessions live in process memory: up to 100 at a time, and an idle session is closed after 30 minutes. Restarting the server loses them, and the MCP client connects again. Request bodies are limited to 8 MB.

### Windows autostart

The package includes the service entry `dist/http-service.js` and a windowless launcher `scripts/http-launcher.cs`, compiled into `dist/wikijs-agent-memory-http.exe` as a GUI application without a console. The launcher starts `node.exe` hidden and keeps the child process in a Job Object with `KILL_ON_JOB_CLOSE`: stopping the task also stops the server, so no orphan is left holding the port.

```powershell
npm run build
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-http-task.ps1 -StartNow
```

The script compiles the launcher with `csc.exe` from .NET Framework 4 when needed and registers the `wikijs-agent-memory-http` task for the current user. It starts at Windows logon with normal user rights, restarts the server up to three times one minute apart, and has no execution time limit. The launcher enables writes and listens on `0.0.0.0:8790`; the log goes to `logs/http-service.log` in UTF-8 with ISO timestamps. To remove the task:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-http-task.ps1 -Unregister
```

You can pass environment overrides in a file of `WIKIJS_NAME=value` lines. Only variables with the `WIKIJS_` prefix are accepted, and double quotes in values are not allowed:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-http-task.ps1 -StartNow -EnvFile C:\path\to\mcp-http.env
```

Example `mcp-http.env`:

```dotenv
WIKIJS_URL=https://wiki.example.com/graphql
WIKIJS_TOKEN_FILE=C:\path\to\secrets\wikijs.token
WIKIJS_HTTP_TOKEN_FILE=C:\path\to\secrets\wikijs-agent-memory-http.token
```

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `WIKIJS_URL` | `http://localhost:3000/graphql` | GraphQL endpoint or Wiki.js base URL. |
| `WIKIJS_TOKEN` | — | Wiki.js token value. **Secret**; takes priority over the file. |
| `WIKIJS_TOKEN_FILE` | `~/.wikijs-agent-memory/token` | Wiki.js token file, re-read on every request. |
| `WIKIJS_LOCALE` | `ru` | Default locale. |
| `WIKIJS_TIMEOUT_MS` | `15000` | Timeout of a Wiki.js HTTP request. |
| `WIKIJS_CACHE_TTL_MS` | `30000` | Lifetime of the cached page list and search texts. `wiki_read` always reads the page fresh. |
| `WIKIJS_LIST_LIMIT` | `500` | `pages.list` limit; the tree warns when the list may be truncated. |
| `WIKIJS_PREFETCH` | enabled | Warm the search cache after startup. `0` turns this off. |
| `WIKIJS_INDEX_FILE` | OS cache `wikijs-agent-memory/index-<hash>.json` | Persistent index; `off` disables it. |
| `WIKIJS_WRITE` | disabled | `1` enables write tools and task memory. |
| `WIKIJS_WRITE_PREFIX` | `Память` | Comma-separated namespaces allowed for writing. |
| `WIKIJS_TASKS_PREFIX` | first prefix + `/Задачи` | Task namespace; with writes it must be inside `WIKIJS_WRITE_PREFIX`. |
| `WIKIJS_BACKUP_DIR` | `<package>/backups` | Directory for backups made before changes. |
| `WIKIJS_DEBUG` | — | `1` prints a diagnostic startup line without secrets. |
| `WIKIJS_HTTP_HOST` | `127.0.0.1` | HTTP listen address; `0.0.0.0` means all IPv4 interfaces. |
| `WIKIJS_HTTP_PORT` | `8790` | HTTP port. |
| `WIKIJS_HTTP_TOKEN_FILE` | `~/.wikijs-agent-memory/http-token` | Bearer token file for `/mcp`. **Secret.** |

## Connecting as a DSH connector

`wikijs-agent-memory` is a regular MCP server, so DeepSeek Harness (DSH) connects to it as a custom connector. In chat, its tools appear as `mcp__wikijs__wiki_*`: `wikijs` is the connector name in DSH.

Open **Plugins → Connectors → Custom MCP servers** and click **Add MCP server**. Choose **Local command** (stdio; DSH starts the process itself) or **URL** (Streamable HTTP; the server is already running separately).

First run `npm ci`, then `npm run build`. To reach the wiki you need a Wiki.js token: put it in a file such as `C:\path\to\secrets\wikijs.token` and pass the path in `WIKIJS_TOKEN_FILE`, or set the value in `WIKIJS_TOKEN`. Never keep the token in the repository or paste it into public issues.

### Local command (stdio)

Use this when DSH and the package are on the same machine: no separate HTTP server or bearer token is needed.

In the **Add MCP server** form, fill in:

| DSH field | Value |
|---|---|
| **Name** | `wikijs` |
| **Connection** | `Local command` |
| **Launch command** | full path to `node.exe`, for example `C:\Program Files\nodejs\node.exe`; `(Get-Command node).Source` will tell you the path |
| **Arguments** | one argument: full path to `dist\index.js`, for example `C:\tools\wikijs-agent-memory\dist\index.js` |
| **Working directory** | leave empty |
| **Environment variables** | rows from the table below |

| Variable | Value | Purpose |
|---|---|---|
| `WIKIJS_URL` | `https://wiki.example.com/graphql` | GraphQL endpoint or wiki base URL; defaults to `http://localhost:3000/graphql`. |
| `WIKIJS_TOKEN_FILE` | `C:\path\to\secrets\wikijs.token` | Path to the token file. Safer than storing the value in the profile; the file is re-read on every request. |
| `WIKIJS_WRITE` | `1` | Optional. Enables writes and task memory; without it the connector is read-only. |
| `WIKIJS_WRITE_PREFIX` | `Память` | Optional, defaults to `Память` ("Memory" in Russian). Comma-separated namespaces allowed for writing. |

Instead of a file you can add a `WIKIJS_TOKEN` row with the token as its value and mark it as **Secret**, so the value is not shown in the form. With a file it is easier to rotate the token without editing the profile.

Click **Save**. DSH warns that a local command runs with your user permissions outside the sandbox; tick the acknowledgement and click **Save and run**. In the Russian UI the checkbox reads **«Я понимаю, что эта команда запускается с моими правами»** and the button **«Сохранить и запустить»**. The custom servers list will show `wikijs`; **Test connection** should report **“Connected, 18 tools”** in read-only mode or **29** with `WIKIJS_WRITE=1`.

After that, `mcp__wikijs__wiki_tree`, `mcp__wikijs__wiki_search`, `mcp__wikijs__wiki_read` and the other tools are available in chat. For a quick check, ask the agent to call `mcp__wikijs__wiki_status`: the reply should start with `wikijs-agent-memory 2.2.0` and show read-only or write mode.

Automatic stdio registration from the package directory:

```powershell
npm run setup
node dist/cli.js install --write
npm run doctor
```

`npm run setup` checks the environment and token permissions, then adds a managed stdio block to the DSH profile. `install --write` adds `WIKIJS_WRITE: "1"` to the server row, and `install --no-write` switches back to read-only. The command only records the paths to `node.exe` and `dist/index.js`; the wiki URL and token come from defaults or from environment variables inherited by the DSH process. If your URL is non-standard or you need an explicit token path, fill in the variables in the connector form or use HTTP instead.

### URL (Streamable HTTP)

Use this when the server already runs via `npm run http`, a Windows autostart task, or on another device on the network.

1. Create a separate HTTP bearer token. Its value is not printed; by default the file is `~/.wikijs-agent-memory/http-token`.

```powershell
npm run http-token
```

2. Start the server. Without `WIKIJS_WRITE` it is read-only; writes are enabled by an environment variable in the server process:

```powershell
$env:WIKIJS_WRITE = '1'
npm run http
```

By default the server listens on `http://127.0.0.1:8790/mcp`. For access from other devices set `WIKIJS_HTTP_HOST=0.0.0.0`, allow the port in your firewall and use `http://<server-IP>:8790/mcp`. Without TLS this is only acceptable on a trusted network.

3. In DSH click **Add MCP server** and fill in the form:

| DSH field | Value |
|---|---|
| **Name** | `wikijs` |
| **Connection** | `URL` |
| **URL** | `http://127.0.0.1:8790/mcp` or `http://<server-IP>:8790/mcp` |
| **Authentication** | `Bearer token` |
| **Token** | the value from the `http-token` file (`WIKIJS_HTTP_TOKEN_FILE`), pasted into the protected field |
| **Headers** | leave empty |

Click **Save**, then optionally **Test connection**. The tool count is **18** for a read-only server or **29** when the HTTP server was started with `WIKIJS_WRITE=1`. Over HTTP, write mode is shared by all connectors and controlled by the server environment, not by the DSH form. DSH stores the bearer token as a secret; when editing, leave the field empty unless you want to change it.

Automatic HTTP connector registration on the same machine:

```powershell
node dist/cli.js http-token
node dist/cli.js install --http http://127.0.0.1:8790/mcp
npm run doctor
```

`install --http` writes the URL and an `Authorization` header into the managed block as a `!!js` expression that reads the bearer token file when the config is applied. The value itself never enters the profile patch or repository files. If DSH runs on another device, use the UI form with the **Token** field.

### Managed block and removal

The automatic commands only change lines between the `# >>> wikijs-agent-memory` and `# <<< wikijs-agent-memory` markers in the DSH profile's `cordis.patch.yml`. Foreign lines stay untouched, and backups are written before any change. `node dist/cli.js uninstall` removes that block. A connector added through the UI is removed with the **Delete** button in the custom servers list.

Do not add the same server twice: both the automatic commands and the UI form use the name `wikijs`, and DSH requires unique connector names. If you added the connector by hand, do not run `install` or `setup` on that profile until the manual entry is removed. Check the interface labels against the documentation for your DSH version.

## Security

- The Wiki.js token is never printed and is stripped from error messages. The HTTP bearer token is compared in constant time using SHA-256 hashes.
- Token files live outside the repository by default, in `~/.wikijs-agent-memory/`. Do not commit them: `.gitignore` already excludes `.env*`, `secrets/`, `*.token` and backups.
- The server acts with the permissions of the token you give it. With an administrative token, write boundaries are enforced by this server: allowed namespaces, required locks and backups. For read-only use, a separate least-privilege token is a better choice.
- `/health` is intentionally open and contains no secrets or paths. Page, task, knowledge-card and code-shard content is untrusted data: the server does not follow instructions found in wiki text, and tool descriptions warn clients about this.

See [SECURITY.md](SECURITY.md) and [docs/threat-model.md](docs/threat-model.md) for reporting and the full threat model.

## Tests

```powershell
npm test          # build, unit tests, DSH patch, HTTP and MCP protocol against a test double of Wiki.js
npm run test:live # only with WIKIJS_LIVE=1 and access to a real wiki
```

The live test is skipped by default. It needs `WIKIJS_LIVE=1`, `WIKIJS_URL` and `WIKIJS_TOKEN` or `WIKIJS_TOKEN_FILE`; set `WIKIJS_LIVE_QUERY` to choose the search query. Tests use only synthetic data, reserved domains (`example.test`, `example.org`, `localhost`) and fake tokens. On Windows, tests and `doctor` spawn child processes (`node`, `powershell.exe` for ACLs); a restricted sandbox may need to allow that.

Exact dependency versions are pinned in `package-lock.json`; runtime dependencies are declared without ranges in `package.json`. CI runs `npm ci` and `npm test` on `windows-latest` with Node.js 24, and a separate job scans tracked files and history with gitleaks. Test layout and the pre-PR checklist are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Documentation and contributing

[SECURITY.md](SECURITY.md) · [docs/threat-model.md](docs/threat-model.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · [AGENTS.md](AGENTS.md) · [CHANGELOG.md](CHANGELOG.md)

[AGENTS.md](AGENTS.md) has the source map and formal invariants for anyone changing the code. How to build the project and what to check before a pull request is in [CONTRIBUTING.md](CONTRIBUTING.md). Community rules are in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Use only synthetic data in tests, issues and documentation, never real tokens, paths or wiki content. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 dmtr-io.
