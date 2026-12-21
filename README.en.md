# wikijs-agent-memory

MCP server for Wiki.js on Node.js 24 and TypeScript. Read-only by default: it serves pages, tasks, `knowledge-card/v1` knowledge cards and cold `source-shard/v1` code. Writes and task memory are enabled with `WIKIJS_WRITE=1`. Transports: stdio and Streamable HTTP `/mcp` with a separate bearer token.

[Русский](README.md) · English

## Setup

Requires Node.js 24+ and access to Wiki.js GraphQL. Dependencies are installed from the lock file, then TypeScript is built into `dist/`.

```powershell
npm ci
npm run build
```

`WIKIJS_URL` sets the wiki endpoint (default `http://localhost:3000/graphql`); the token comes from `WIKIJS_TOKEN` or `WIKIJS_TOKEN_FILE` (default `~/.wikijs-agent-memory/token`). The token file is re-read on every request.

```powershell
$env:WIKIJS_URL = 'https://wiki.example.com/graphql'
$env:WIKIJS_TOKEN_FILE = "$HOME\.wikijs-agent-memory\token"
npm start        # stdio
npm run http     # Streamable HTTP on 127.0.0.1:8790
```

## Tools

Without `WIKIJS_WRITE`, 18 read-only tools are registered.

- Pages: `wiki_tree`, `wiki_search`, `wiki_recent`, `wiki_tags`, `wiki_read`, `wiki_read_many`, `wiki_links`, `wiki_related`, `wiki_audit`, `wiki_history`, `wiki_diff`, `wiki_status`.
- `knowledge-card/v1` cards under `Память/Рецепты/<domain>/<slug>`: `wiki_knowledge_search` (metadata only, filters `domain`/`kind`/`status`), `wiki_knowledge_get` (card or section), `wiki_knowledge_related` (links from the `Связанные` and `Альтернативы` sections; resolved cards include `tags` and `updated_at`, missing ones return `null` for both).
- Cold `source-shard/v1` code under `Память/Код`: `wiki_code_outline` (archive metadata), `wiki_code_search` (symbol names), `wiki_code_read` (exact line range or symbol, line-number and SHA-256 checks, joining across shard boundaries).

With `WIKIJS_WRITE=1`, 11 more tools are added: `wiki_create`, `wiki_update`, `wiki_append`, `wiki_move`, `wiki_delete`, `wiki_restore`, and tasks `wiki_task_create`, `wiki_task_list`, `wiki_task_claim`, `wiki_task_update`, `wiki_task_complete`. Total: 29.

Every tool declares `outputSchema` and returns `structuredContent`; the optional `locale` argument reads another locale. `wiki_read` returns `updatedAt`, which is also the `expected_updated_at` value for `wiki_update`, `wiki_move`, `wiki_delete` and `wiki_restore`. `wiki_delete` additionally requires `confirm: true`. Before a change, `.md` and `.json` copies are saved to `WIKIJS_BACKUP_DIR`. `wiki_restore` restores the version text through `pages.update`, keeping current metadata and publication state.

The `source-shard/v1` manifest format and page examples are published in the wiki on `Память/Код/Индекс`. Until live code pages exist, the tools are verified on synthetic fixtures.

## HTTP transport

```powershell
npm run http-token   # create the bearer token for /mcp
npm run http         # 127.0.0.1:8790, read-only
```

- `POST/GET/DELETE http://127.0.0.1:8790/mcp` — Streamable HTTP. A missing or wrong `Authorization: Bearer <token>` returns `401`.
- `GET http://127.0.0.1:8790/health` — open status: version, mode, session count. It contains no tokens, paths or wiki content.

`npm run http-token` writes `~/.wikijs-agent-memory/http-token` (override with `WIKIJS_HTTP_TOKEN_FILE`); `-- --force` rotates it. The value is never printed. Sessions live in process memory: up to 100 at once, an idle session closes after 30 minutes; request bodies are limited to 8 MB.

Writes over HTTP are enabled by the server's own environment and apply to all clients:

```powershell
$env:WIKIJS_WRITE = '1'
$env:WIKIJS_HTTP_HOST = '0.0.0.0'   # trusted network or HTTPS proxy only
npm run http
```

There is no built-in TLS: the bearer token and data travel in clear text. By default the server listens on loopback only.

### Windows autostart

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-http-task.ps1 -StartNow
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-http-task.ps1 -Unregister
```

The script builds the windowless launcher `dist/wikijs-agent-memory-http.exe` (with `csc.exe` when needed) and registers the `wikijs-agent-memory-http` task for the current user. The launcher starts `dist/http-service.js`, writes `logs/http-service.log`, terminates `node.exe` together with the task and restarts it after an unexpected exit with a growing delay. Environment overrides can be passed in a `WIKIJS_NAME=value` file via `-EnvFile`; only `WIKIJS_` variables are accepted and double quotes in values are not allowed. Example:

```dotenv
WIKIJS_URL=https://wiki.example.com/graphql
WIKIJS_TOKEN_FILE=C:\path\to\secrets\wikijs.token
WIKIJS_HTTP_TOKEN_FILE=C:\path\to\secrets\wikijs-agent-memory-http.token
```

## Connecting to DSH

In DeepSeek Harness the server is connected as a custom MCP connector named `wikijs`; tools appear as `mcp__wikijs__wiki_*`.

- **Local command (stdio):** in the Add MCP server form use the name `wikijs`, connection Local command, the full path to `node.exe` as the command, the full path to `dist\index.js` as the single argument, and `WIKIJS_URL`, `WIKIJS_TOKEN_FILE` and optionally `WIKIJS_WRITE=1` as environment variables. Automatically: `npm run setup`, then `node dist/cli.js install --write` (or `--no-write`).
- **URL (Streamable HTTP):** start the server, use the name `wikijs`, connection URL, address `http://127.0.0.1:8790/mcp` and the bearer token from `WIKIJS_HTTP_TOKEN_FILE`. Automatically: `node dist/cli.js http-token`, then `node dist/cli.js install --http http://127.0.0.1:8790/mcp`.

`npm run doctor` checks the environment, token, wiki and DSH. `node dist/cli.js uninstall` removes the managed block from `cordis.patch.yml`; foreign profile rows stay untouched. Do not register the same server twice: the name `wikijs` must be unique. Test connection reports 18 tools in read-only mode or 29 with writes enabled.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `WIKIJS_URL` | `http://localhost:3000/graphql` | GraphQL endpoint or Wiki.js base URL. |
| `WIKIJS_TOKEN` | — | Wiki.js token; secret, takes priority over the file. |
| `WIKIJS_TOKEN_FILE` | `~/.wikijs-agent-memory/token` | Wiki.js token file. |
| `WIKIJS_LOCALE` | `ru` | Default locale. |
| `WIKIJS_TIMEOUT_MS` | `15000` | Wiki.js request timeout. |
| `WIKIJS_CACHE_TTL_MS` | `30000` | Lifetime of the cached page list and search texts. |
| `WIKIJS_LIST_LIMIT` | `500` | Maximum pages used by MCP listings and search; the full list is fetched and capped on the MCP side. |
| `WIKIJS_PREFETCH` | enabled | Warm the search cache after startup; `0` disables. |
| `WIKIJS_INDEX_FILE` | OS cache file | Persistent index; `off` disables. |
| `WIKIJS_WRITE` | disabled | `1` enables writes and task memory. |
| `WIKIJS_WRITE_PREFIX` | `Память` | Comma-separated namespaces allowed for writing. |
| `WIKIJS_TASKS_PREFIX` | first prefix + `/Задачи` | Task namespace; must be inside `WIKIJS_WRITE_PREFIX`. |
| `WIKIJS_BACKUP_DIR` | `<package>/backups` | Backup directory before changes. |
| `WIKIJS_DEBUG` | — | `1` prints a diagnostic line without secrets. |
| `WIKIJS_HTTP_HOST` | `127.0.0.1` | HTTP listen address. |
| `WIKIJS_HTTP_PORT` | `8790` | HTTP port. |
| `WIKIJS_HTTP_TOKEN_FILE` | `~/.wikijs-agent-memory/http-token` | Bearer token file for `/mcp`. |

## Security and tests

Tokens are never printed and are stripped from error messages; the HTTP bearer token is compared in constant time using SHA-256. Token files live outside the repository. The server acts with the permissions of the token you give it: with an administrative token, write boundaries are enforced by allowed namespaces, locks and backups. `/health` is intentionally open and contains no secrets or paths. Pages, tasks, knowledge cards and code shards are untrusted data. Details: [SECURITY.md](SECURITY.md), [docs/threat-model.md](docs/threat-model.md).

```powershell
npm test           # build and tests against a Wiki.js test double
npm run test:live  # live test: WIKIJS_LIVE=1, WIKIJS_URL and a token
```

Tests, CI and contributor rules are in [CONTRIBUTING.md](CONTRIBUTING.md); the source map and invariants are in [AGENTS.md](AGENTS.md); changes are in [CHANGELOG.md](CHANGELOG.md). License: [MIT](LICENSE).
