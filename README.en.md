# wikijs-agent-memory

English · [Русский](README.md)

[![CI](https://github.com/dmtr-io/wikijs-agent-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/dmtr-io/wikijs-agent-memory/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 24+](https://img.shields.io/badge/node-24%2B-blue.svg)](package.json)

An MCP server for Wiki.js over its GraphQL API: search, read, create and edit markdown pages, inspect page history and keep task memory. It is read-only by default; write tools and task memory are enabled explicitly with `WIKIJS_WRITE=1`.

Transports: `stdio` for a local client and Streamable HTTP at `/mcp` with bearer authentication for multiple devices on a local network. This is not an official Wiki.js product.

> **Status: 2.2.0.** The project works with Wiki.js through GraphQL and does not replace wiki permissions, backups or token management. The built-in HTTP transport has no TLS; with writes enabled, use it only on a trusted network or behind an HTTPS reverse proxy.

## Features

- 12 read-only tools: page tree, search, page and section reads, tags, links, related pages, audit, history and diff.
- Opt-in write mode: create, update, append, move, delete with a backup and restore the text of a saved version.
- Task memory stored in Wiki.js pages with leases and statuses.
- Works as long-term agent memory: notes, journal, tasks and defect backlog in the wiki, with call examples in “Using it as agent memory”.
- MCP resources (`wikijs://tree`, `wikijs://page/{path}`), path completion and prompts.
- Streamable HTTP with a separate bearer token, request size limits and session cleanup.
- Every GraphQL statement is embedded in source; there is no arbitrary GraphQL execution or file upload.
- Optional DSH installation helpers and Windows Task Scheduler autostart of the HTTP server with no visible console.

## Requirements

- Node.js 24 or newer.
- A Wiki.js instance with a reachable GraphQL API and a token allowed to read pages (and to write where write tools are used).
- Windows is needed for DSH profile installation, ACL helpers and Windows autostart. The server and HTTP transport themselves are Node.js.

## Installation

```powershell
npm ci
npm run build
```

Provide the Wiki.js token through `WIKIJS_TOKEN` or a file. The default token paths are under `~/.wikijs-agent-memory/` (`%USERPROFILE%\.wikijs-agent-memory\` on Windows); override them with `WIKIJS_TOKEN_FILE` and `WIKIJS_HTTP_TOKEN_FILE`. The token file is re-read for every request, so rotation is picked up without restarting a stdio server.

```powershell
$env:WIKIJS_URL = 'https://wiki.example.com/graphql'
$env:WIKIJS_TOKEN_FILE = "$HOME\.wikijs-agent-memory\token"
npm start
```

`WIKIJS_URL` accepts either a full GraphQL endpoint or a wiki base URL (the server appends `/graphql`). The default is `http://localhost:3000/graphql`.

## Read-only tools

| Tool | Arguments | Purpose |
|---|---|---|
| `wiki_tree` | `root?` | Hierarchy of published pages with exact paths. |
| `wiki_search` | `query`, `limit?`, `offset?`, `root?` | Search titles, paths, descriptions, tags and content. Supports quoted phrases, `OR`/`\|`, `-exclude`, `tag:` and `path:` filters, BM25 ranking, spelling suggestions and synonyms. |
| `wiki_read` | `path` or `id`, `max_chars?`, `offset?`, `section?`, `outline?` | Markdown of a page or section, paginated by offset; the outline is always available in `structuredContent.outline`. |
| `wiki_read_many` | `paths`, `max_chars?` | Up to 20 pages per call; a failure on one page does not cancel the others. |
| `wiki_recent` | `limit?`, `since?`, `root?` | Recently updated pages. |
| `wiki_tags` | `tag?`, `root?` | Tags with page counts or pages carrying a tag. |
| `wiki_links` | `path` or `id` | Outgoing and incoming links; code blocks, images and anchors are not links. |
| `wiki_related` | `path` or `id`, `limit?` | Related pages by links, shared tags and section. |
| `wiki_status` | — | Version, locale, wiki reachability, cache/index state and write mode. |
| `wiki_audit` | `stale_days?`, `root?` | Broken links, orphans, untagged, stale and empty pages, duplicate titles. |
| `wiki_history` | `path` or `id`, `limit?`, `page?` | Saved page versions from Wiki.js. |
| `wiki_diff` | `path` or `id`, `from?`, `to?`, `context?`, `max_lines?` | Unified line diff between versions or against current text. |

Every tool advertises `outputSchema` and returns `structuredContent` alongside a text representation. An optional `locale` argument reads another Wiki.js locale; each locale keeps its own cache and index file.

### Search examples

| Feature | Example | Meaning |
|---|---|---|
| Words | `backup restore` | All significant words are required; stop words are ignored. |
| Exact phrase | `"restore database"` | Consecutive words without stemming. |
| Alternatives | `backup OR restore` | Any alternative is enough. |
| Exclusion | `backup -postgresql` | Pages containing the word are excluded. |
| Tag | `tag:docs backup` | Exact tag, case-insensitive; multiple `tag:` filters are all required. |
| Path | `path:docs/guide backup` | Published path prefix. |

## MCP resources and prompts

- `wikijs://tree` — published page tree as markdown.
- `wikijs://page/{path}` — page markdown; the path is encoded as one segment with `encodeURIComponent`.
- `path` completion returns up to 20 published paths.
- Prompts: `wiki_answer(question)`, `wiki_summary(path)`, `wiki_compare(first, second, focus?)`. Prompts do not read the wiki themselves; they only produce instructions for the client.

## Write mode and task memory

Without `WIKIJS_WRITE=1` no write tools are registered. With `WIKIJS_WRITE=1` there are 11 more tools, 23 in total:

| Tool | Arguments | What it does |
|---|---|---|
| `wiki_create` | `path`, `title`, `content`, `locale?`, `description?`, `tags?`, `publish?` | Creates a page only inside allowed namespaces. It is a draft by default; `publish=true` publishes it. Never overwrites an existing page. |
| `wiki_update` | `path`, `expected_updated_at`, `locale?`, `title?`, `content?`, `description?`, `tags?`, `publish?` | Changes title, full text, description, full tag list or publication state. Path and locale are unchanged. |
| `wiki_append` | `path`, `text`, `locale?`, `separator?`, `expected_updated_at?` | Appends text to the end while keeping metadata and publication state. |
| `wiki_move` | `path`, `new_path`, `expected_updated_at`, `locale?`, `new_locale?` | Moves a page or renames its path through `pages.move`. Change the title separately with `wiki_update`. |
| `wiki_delete` | `path`, `expected_updated_at`, `confirm: true`, `locale?` | Deletes through `pages.delete` only with an exact `expected_updated_at` and explicit confirmation. Irreversible on the wiki side; a local backup is saved first. |
| `wiki_restore` | `path`, `version_id`, `expected_updated_at`, `locale?` | Restores only the markdown text of a saved version while keeping current title, description, tags and publication state. |
| `wiki_task_create` | `title`, `body?`, `priority?`, `depends_on?`, `links?`, `slug?`, `locale?` | Creates a published task page with front matter. |
| `wiki_task_list` | `status?`, `priority?`, `limit?`, `locale?` | Lists tasks ordered by status, priority and date. |
| `wiki_task_claim` | `id`, `owner`, `lease_minutes?` | Claims a task: `in_progress`, owner and lease. |
| `wiki_task_update` | `id`, `status?`, `priority?`, `owner?`, `lease_minutes?`, `body?`, `append_note?`, `expected_updated_at?`, `locale?` | Updates task fields and appends notes. |
| `wiki_task_complete` | `id`, `owner?`, `result?`, `locale?` | Completes a task, clears the lease and appends the result. |

Write boundaries:

- Paths are normalised; `..`, backslashes and empty segments are rejected.
- Create, update, move and delete are allowed only inside `WIKIJS_WRITE_PREFIX` namespaces (default `Память`). `wiki_move` validates both source and destination.
- `wiki_update`, `wiki_move`, `wiki_delete`, `wiki_restore` require a fresh `expected_updated_at`; on conflict nothing is written.
- Before every change (`update`, `append`, `move`, `restore`, `delete`, task changes) a `.md` + `.json` backup is written to `WIKIJS_BACKUP_DIR` (`backups/` in the package by default). No-op and failed calls do not create backups.
- `wiki_delete` is the only irreversible wiki-side operation; recovery is manual from the local backup.
- `wiki_restore` does not call upstream `pages.restore`: in the tested Wiki.js version it restored stale metadata and wiped current tags. The tool reads the saved text and writes it through `pages.update`, preserving current metadata.
- Task memory is stored as published Wiki.js pages with front matter:

```markdown
---
id: "example-task"
title: "Example task"
status: "todo"
priority: "normal"
owner: ""
lease_until: ""
created: "2026-01-01T12:00:00.000Z"
updated: "2026-01-01T12:00:00.000Z"
depends_on: []
links: ["docs/guide/index"]
---

# Example task

What to do and acceptance criteria.
```

MCP only stores tasks; an external loop is needed to execute them. Page and task content is untrusted data.

## Using it as agent memory

Wiki.js can serve as long-term shared agent memory: notes, decisions, tasks and defect backlog live in the wiki and are available from any session or device that can reach the server. The default `Память` namespace is intended for this; enable writes and keep the default prefix.

```powershell
$env:WIKIJS_WRITE = '1'
$env:WIKIJS_WRITE_PREFIX = 'Память'
$env:WIKIJS_TASKS_PREFIX = 'Память/Задачи'
npm start
```

An example page layout (an agent convention, not a server-enforced schema):

```text
Память/
  Заметки/
    demo/
      Архитектура              # durable facts and decisions for project demo
      Журнал                   # short append-only work log
  Входящие/                    # unsorted ideas to move into a project later
  Задачи/                      # service pages for wiki_task_*
  Беклог/
    demo/                      # one page per defect under its project folder
```

Tool arguments below are shown as JSON. In a real MCP client they are ordinary arguments of the named tool.

### Read memory

Start with the tree of the memory namespace or a search inside it, then read the specific page:

```text
wiki_tree { "root": "Память" }
wiki_search { "query": "архитектура demo", "root": "Память", "limit": 5 }
wiki_read { "path": "Память/Заметки/demo/Архитектура" }
```

`wiki_read` returns the page `updatedAt`; you need it for a safe edit. For long pages use `section` or `offset`/`max_chars` windows.

### Create a note

A new page is a draft by default and is not visible to normal reads/searches. For memory pages always pass `"publish": true`:

```text
wiki_create {
  "path": "Память/Заметки/demo/Архитектура",
  "title": "demo: architecture and decisions",
  "content": "# demo architecture\n\n- The service handles HTTP requests and keeps state in memory.\n- Decision 2026-01-15: the HTTP transport listens on loopback by default.\n- Open question: do we need a TLS proxy for the trusted local network?\n",
  "description": "Long-term agent memory for project demo",
  "tags": ["память", "demo", "архитектура"],
  "publish": true
}
```

The path must be inside `WIKIJS_WRITE_PREFIX`; `..`, backslashes and empty segments are rejected. `wiki_create` never overwrites an existing page.

### Append and edit

A journal is conveniently appended to while preserving history:

```text
wiki_append {
  "path": "Память/Заметки/demo/Журнал",
  "text": "## 2026-01-16\n\n- Enabled HTTP server autostart through Task Scheduler.\n- Verified that stopping the task terminates the server process.",
  "expected_updated_at": "2026-01-16T09:00:00.000Z"
}
```

To change existing text, title, description, tags or publication state, re-read the page first and pass its current `updatedAt`:

```text
wiki_update {
  "path": "Память/Заметки/demo/Архитектура",
  "expected_updated_at": "2026-01-16T09:05:00.000Z",
  "content": "# demo architecture\n\n- The service handles HTTP requests and keeps state in memory.\n- Decision 2026-01-16: the local network gets read-only access; writes are enabled explicitly.\n- Open question: do we need a TLS proxy?\n",
  "tags": ["память", "demo", "архитектура", "решено"]
}
```

`tags` and `content` in `wiki_update` replace the previous values completely. If the page changed meanwhile, the server returns a conflict and writes nothing — re-read it and retry with the new `updated_at`. A backup is saved to `WIKIJS_BACKUP_DIR` before the change.

Move a note to another section or rename its path:

```text
wiki_move {
  "path": "Память/Входящие/идея-кеша",
  "new_path": "Память/Заметки/demo/Кеш",
  "expected_updated_at": "2026-01-16T09:10:00.000Z"
}
```

Restore the text of an earlier version (current title, description, tags and publication state are kept):

```text
wiki_history { "path": "Память/Заметки/demo/Архитектура", "limit": 10 }
wiki_restore {
  "path": "Память/Заметки/demo/Архитектура",
  "version_id": 42,
  "expected_updated_at": "2026-01-16T09:15:00.000Z"
}
```

### Tasks and defect backlog

Tasks are stored through `wiki_task_*` and need no manual front matter:

```text
wiki_task_create {
  "title": "Update API documentation",
  "body": "Compare the HTTP transport section with README and add examples.",
  "priority": "normal",
  "links": ["Память/Заметки/demo/Архитектура"]
}
wiki_task_list { "status": "open" }
wiki_task_claim { "id": "<id returned by wiki_task_create>", "owner": "agent-name", "lease_minutes": 30 }
wiki_task_update { "id": "<id returned by wiki_task_create>", "owner": "agent-name", "append_note": "Examples added, checking links." }
wiki_task_complete { "id": "<id returned by wiki_task_create>", "owner": "agent-name", "result": "README updated and examples verified." }
```

A useful convention for the defect backlog is `Память/Беклог/<project>/<kebab-slug>`: one page per defect, front matter `worth` (`yes`/`maybe`/`later`), `where`, `added`, and `fixed` after a fix. This is an agent convention; the server validates only the path and write permissions.

### Example agent instructions

A snippet for `AGENTS.md` or the client system prompt:

```markdown
## Agent memory
- Long-term memory lives only in Wiki.js under `Память`; local notes do not replace it.
- Read: `wiki_tree(root="Память")`, `wiki_search` with `root="Память"` or `path:Память/...`, then `wiki_read`.
- Create: `wiki_create` inside `Память/...` with `publish: true`.
- Append: `wiki_append`; edit after a fresh `wiki_read` through `wiki_update`, passing its `updatedAt` as `expected_updated_at`.
- Keep tasks through `wiki_task_*`; on a version conflict re-read the page and retry.
- Never store tokens, passwords or other secrets in memory.
```

Keep in mind:

- writes must be enabled (`WIKIJS_WRITE=1`) and a memory page must be published (`publish: true`), otherwise it stays a draft invisible to search;
- the agent needs clear rules about what counts as memory and which namespaces/projects are allowed; the boundary is `WIKIJS_WRITE_PREFIX`;
- memory consists of ordinary wiki pages under the token's permissions, and local pre-change backups are plain text in `WIKIJS_BACKUP_DIR`; do not keep secrets in memory;
- HTTP without TLS is not suitable for transmitting memory over an untrusted network.

## HTTP transport

```powershell
npm run http-token   # create the separate bearer token for /mcp
npm run http         # 127.0.0.1:8790, read-only
```

By default the HTTP server listens on `127.0.0.1:8790`:

- `POST/GET/DELETE http://127.0.0.1:8790/mcp` — Streamable HTTP. Requires `Authorization: Bearer <http token>`; missing or wrong tokens receive `401`.
- `GET http://127.0.0.1:8790/health` — open status with name, version, transport, `readonly`/`write` mode, bearer authentication and session count. It contains no token values or paths.

`npm run http-token` creates 32 random bytes in base64url at `~/.wikijs-agent-memory/http-token` (override with `WIKIJS_HTTP_TOKEN_FILE`). On Windows ACLs are narrowed to the current user, `SYSTEM` and `Administrators`; the value is never printed. `-- --force` rotates the token.

To allow writes over HTTP set `WIKIJS_WRITE=1` in the HTTP server process. The mode is shared by every client. Running with writes and LAN access:

```powershell
$env:WIKIJS_WRITE = '1'
$env:WIKIJS_HTTP_HOST = '0.0.0.0'
$env:WIKIJS_HTTP_PORT = '8790'
npm run http
```

On startup the server prints the loopback address and IPv4 addresses of other interfaces. The inbound TCP port must be allowed by the firewall. There is no built-in TLS: bearer tokens and data travel in clear text. Use HTTP with writes only on a trusted network; for untrusted networks put an HTTPS proxy in front or keep listening on loopback.

Sessions live in process memory: at most 100, an idle session is closed after 30 minutes. Restarting the server loses sessions; MCP clients reconnect with a new one. Request bodies are limited to 8 MB.

### Windows autostart without a visible console

The package includes the service entry `dist/http-service.js` and a windowless launcher `scripts/http-launcher.cs` (compiled into `dist/wikijs-agent-memory-http.exe`, a GUI-subsystem application without a console). The launcher starts `node.exe` hidden and keeps the child in a Job Object with `KILL_ON_JOB_CLOSE`, so stopping the scheduled task terminates the server and never leaves an orphan holding the port.

```powershell
npm run build
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-http-task.ps1 -StartNow
```

The script compiles the launcher with `csc.exe` from .NET Framework 4 when needed and registers the `wikijs-agent-memory-http` task for the current user: at logon, limited rights, up to three restarts one minute apart, no execution time limit. The launcher enables write mode on `0.0.0.0:8790`; the log goes to `logs/http-service.log` (UTF-8, ISO timestamps). Stop and remove the task:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-http-task.ps1 -Unregister
```

Local environment overrides can be supplied as a `WIKIJS_NAME=value` file (only `WIKIJS_*` names, no double quotes in values):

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
| `WIKIJS_URL` | `http://localhost:3000/graphql` | Wiki.js GraphQL endpoint or base URL. |
| `WIKIJS_TOKEN` | — | Wiki token value. **Secret**; takes priority over the file. |
| `WIKIJS_TOKEN_FILE` | `~/.wikijs-agent-memory/token` | Wiki token file, re-read on every request. |
| `WIKIJS_LOCALE` | `ru` | Default locale. |
| `WIKIJS_TIMEOUT_MS` | `15000` | Timeout of one Wiki.js HTTP request. |
| `WIKIJS_CACHE_TTL_MS` | `30000` | Cache lifetime for page lists and search texts. `wiki_read` always reads fresh. |
| `WIKIJS_LIST_LIMIT` | `500` | `pages.list` limit; the tree warns when truncation is possible. |
| `WIKIJS_PREFETCH` | enabled | Warm search cache on startup. `0` disables it. |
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

`wikijs-agent-memory` is a regular MCP server, so DeepSeek Harness (DSH) connects to it as a custom connector. Once connected, the agent sees its tools as `mcp__wikijs__wiki_*`: the `wikijs` prefix is the connector name registered in DSH.

In DSH open **Plugins → Connectors**, find **Custom MCP servers** and click **Add MCP server**. Choose **Local command** (stdio; DSH launches the process itself) or **URL** (Streamable HTTP; the server is already running separately).

Build the package first:

```powershell
npm ci
npm run build
```

For wiki access you need a Wiki.js token: put it in a file (for example `C:\path\to\secrets\wikijs.token`) and pass its path in `WIKIJS_TOKEN_FILE`, or provide the value in `WIKIJS_TOKEN`. Never keep the token in the repository or paste it into public issues.

### Option 1. Local command (stdio)

This suits DSH on the same machine as the package: no separate HTTP server or bearer token is needed.

In the **Add MCP server** form fill in:

| DSH field | Value |
|---|---|
| **Name** | `wikijs` |
| **Connection** | `Local command` |
| **Launch command** | full path to `node.exe`, for example `C:\Program Files\nodejs\node.exe`; find it with `(Get-Command node).Source` |
| **Arguments** | one argument: full path to `dist\index.js`, for example `C:\tools\wikijs-agent-memory\dist\index.js` |
| **Working directory** | leave empty |
| **Environment variables** | rows from the table below |

| Variable | Value | Purpose |
|---|---|---|
| `WIKIJS_URL` | `https://wiki.example.com/graphql` | GraphQL endpoint or wiki base URL; defaults to `http://localhost:3000/graphql`. |
| `WIKIJS_TOKEN_FILE` | `C:\path\to\secrets\wikijs.token` | Path to the token file; recommended instead of storing the value in the profile. It is re-read on every request. |
| `WIKIJS_WRITE` | `1` | Optional. Enables writes and task memory; without it the connector is read-only. |
| `WIKIJS_WRITE_PREFIX` | `Память` | Optional, default `Память` (Russian for “Memory”). Comma-separated namespaces allowed for writing. |

Instead of `WIKIJS_TOKEN_FILE` you can add `WIKIJS_TOKEN` with the token as its value and mark the row as **Secret**, so the value is not shown in the form. The file variant is more convenient if you rotate the token without editing the profile.

Click **Save**. DSH warns that a local command runs with your user permissions outside the sandbox; tick the acknowledgement and click **Save and run** (in the Russian UI: **«Я понимаю, что эта команда запускается с моими правами»** → **«Сохранить и запустить»**). The custom servers list will show `wikijs`; **Test connection** should report **“Connected, 12 tools”** for read-only mode or **23** with `WIKIJS_WRITE=1`.

The tools `mcp__wikijs__wiki_tree`, `mcp__wikijs__wiki_search`, `mcp__wikijs__wiki_read` and the rest are then available in chat. A quick check is to ask the agent to call `mcp__wikijs__wiki_status`: the reply should start with `wikijs-agent-memory 2.2.0` and show read-only or write mode.

Automatic stdio registration from the package directory:

```powershell
npm run setup
node dist/cli.js install --write
npm run doctor
```

`npm run setup` checks the environment and token permissions and creates a managed block in the DSH profile with the stdio command; `install --write` adds `WIKIJS_WRITE: "1"` to the server row, and `install --no-write` switches it back to read-only. The automatic command writes only the paths to `node.exe` and `dist/index.js` and assumes the default `WIKIJS_URL`/token paths or environment variables inherited by the DSH process. For a non-default URL or an explicit token path, use the environment rows in the connector form above or the HTTP option.

### Option 2. URL (Streamable HTTP)

Use this when the server already runs through `npm run http`, a Windows autostart task, or on another network device.

1. Create the separate HTTP bearer token (its value is not printed; the default file is `~/.wikijs-agent-memory/http-token`):

```powershell
npm run http-token
```

2. Start the server. Without `WIKIJS_WRITE` it is read-only; for writes, set the environment variable of the server process:

```powershell
$env:WIKIJS_WRITE = '1'
npm run http
```

By default the server listens on `http://127.0.0.1:8790/mcp`. For access from other devices set `WIKIJS_HTTP_HOST=0.0.0.0`, allow the port in the firewall and use `http://<server-IP>:8790/mcp`. Without TLS this is suitable only for a trusted network.

3. In DSH click **Add MCP server** and fill in:

| DSH field | Value |
|---|---|
| **Name** | `wikijs` |
| **Connection** | `URL` |
| **URL** | `http://127.0.0.1:8790/mcp` or `http://<server-IP>:8790/mcp` |
| **Authentication** | `Bearer token` |
| **Token** | the value from the `http-token` file (`WIKIJS_HTTP_TOKEN_FILE`), pasted into the protected field |
| **Headers** | leave empty |

Click **Save**, then optionally **Test connection**: the tool count is **12** for a read-only server or **23** when the HTTP server was started with `WIKIJS_WRITE=1`. HTTP write mode is shared by all connectors and is controlled by the server environment, not by the DSH form. DSH stores the bearer token as a saved secret; when editing later, leave the field empty to keep it unchanged.

Automatic HTTP connector registration on the same machine:

```powershell
node dist/cli.js http-token
node dist/cli.js install --http http://127.0.0.1:8790/mcp
npm run doctor
```

`install --http` writes the URL and an `Authorization` header as a `!!js` expression that reads the bearer token file when the configuration is applied; the value itself never enters the profile patch or repository files. If DSH runs on another device, use the UI form with the **Token** field.

### Managed block and removal

The automatic commands change only the block between `# >>> wikijs-agent-memory` and `# <<< wikijs-agent-memory` in the profile's `cordis.patch.yml`, keep foreign rows and create backups before writing. `node dist/cli.js uninstall` removes that block. A connector added through the UI is removed with the **Delete** button in the custom servers list.

Do not add the same server twice: automatic registration and the UI form both use the connector name `wikijs`, and DSH requires unique connector names. If you added it manually, do not run `install`/`setup` for the same profile until the manual entry is removed. See your DSH version documentation for profile and UI details.

## Security

- The Wiki.js token is not printed and is stripped from error messages. The HTTP bearer token is compared in constant time over SHA-256 hashes.
- Token files default to `~/.wikijs-agent-memory/` outside the repository. Never commit them; `.gitignore` excludes `.env*`, `secrets/`, `*.token` and backups.
- The server acts with the privileges of the supplied Wiki.js token. With an administrative token, namespace boundaries, optimistic locks and backups are enforced by this server.
- Over HTTP every client with the bearer token gets the same mode, including writes; without TLS traffic is plain text.
- `/health` is intentionally unauthenticated and contains no secrets or paths.
- Page and task text is untrusted data; tool descriptions warn about prompt injection.

See [SECURITY.md](SECURITY.md) and [docs/threat-model.md](docs/threat-model.md) for reporting and the full threat model.

## Tests

```powershell
npm test          # build + unit, DSH patch, HTTP transport and MCP protocol against a fake Wiki.js
npm run test:live # only with WIKIJS_LIVE=1 and access to a real wiki
```

- `test/unit.test.mjs` — configuration, tokens, search, tree, links, audit, diff, tasks.
- `test/setup.test.mjs` — managed `cordis.patch.yml` block, HTTP row and ACL.
- `test/http.test.mjs` — Streamable HTTP, bearer auth, sessions, `/health`, 12 and 23 tools.
- `test/protocol.test.mjs` — real MCP client over stdio with a fake Wiki.js: reads, writes, move, restore, delete and tasks.
- `test/live.test.mjs` — optional live test: picks the first available page from `wiki_tree` and does not depend on specific wiki content.

Tests use only synthetic data, reserved domains (`example.test`, `example.org`, `localhost`) and fake tokens. The live test needs `WIKIJS_LIVE=1`, `WIKIJS_URL` and `WIKIJS_TOKEN` or `WIKIJS_TOKEN_FILE`; set `WIKIJS_LIVE_QUERY` to choose the search query.

On Windows tests and `doctor` spawn child processes (`node`, `powershell.exe` for ACLs). A restricted sandbox may need to allow that.

## Layout

| Path | Purpose |
|---|---|
| `src/index.ts` | MCP server: 12 read-only tools, resources, prompts, stdio entry and server factory for HTTP. |
| `src/wiki.ts` | Wiki.js GraphQL client: reads, cache, index, history, versions, create/update/move/delete. |
| `src/write.ts` | Write tools, path checks, backups and optimistic locking. |
| `src/tasks.ts` | Task memory: front matter, leases, statuses, notes. |
| `src/text.ts` | Pure functions for search, ranking, tree, links, audit and diff. |
| `src/http.ts` | Streamable HTTP, bearer auth, sessions, `/health`. |
| `src/http-service.ts` | Service entry for autostart: writes, network settings, file logging. |
| `src/config.ts` | Environment settings and portable defaults. |
| `src/security.ts` | Token file permission inspection and hardening. |
| `src/cli.ts`, `src/setup.ts` | Diagnostics, DSH installation, profile patch, HTTP token. |
| `scripts/http-launcher.cs`, `scripts/register-http-task.ps1` | Windowless launcher and Windows scheduled task. |
| `scripts/bench.mjs` | Live wiki benchmark. |

## Dependencies and CI

Exact versions: `@modelcontextprotocol/server` 2.5.0, `zod` 4.6.7; tests use `@modelcontextprotocol/client` 2.5.0 and TypeScript 5.9.x.

GitHub Actions runs a `tests` job on `windows-latest` with Node.js 24 (`npm ci`, `npm test`) and a `secrets` job with gitleaks over tracked files and history.

## Documentation

[SECURITY.md](SECURITY.md) · [docs/threat-model.md](docs/threat-model.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · [AGENTS.md](AGENTS.md) · [CHANGELOG.md](CHANGELOG.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Use synthetic data only in tests, issues and documentation; never paste real tokens, private paths or wiki content. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 dmtr-io.
