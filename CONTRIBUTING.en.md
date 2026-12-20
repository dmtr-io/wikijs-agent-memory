# Contributing

[Русский](CONTRIBUTING.md) · English

`wikijs-agent-memory` is an MCP server for Wiki.js written in Node.js and TypeScript. It reads pages over GraphQL and only enables writes and task memory with an explicit flag; it works over stdio or Streamable HTTP. Here is how to build it and what to check before sending a pull request.

If you work with an AI assistant, hand it [AGENTS.md](AGENTS.md) first: it contains the commands, source map, security invariants and definition of done.

## Setup

You need Node.js 24 or newer and npm. Verifying the Windows autostart launcher also requires PowerShell and .NET Framework 4 (`csc.exe`).

```powershell
npm ci
npm run build
npm test
```

`npm test` builds TypeScript and runs tests against a test double of Wiki.js: unit tests, the DSH profile patch, the HTTP transport and the MCP protocol. The live test is skipped by default; to run it against your own test wiki, provide its URL and token:

```powershell
$env:WIKIJS_LIVE = '1'
$env:WIKIJS_URL = 'https://wiki.example.com/graphql'
$env:WIKIJS_TOKEN_FILE = "$HOME\.wikijs-agent-memory\token"
$env:WIKIJS_LIVE_QUERY = 'wiki'
npm run test:live
```

On Windows, tests and `doctor` spawn child processes (`node`, `powershell.exe` for ACLs). A restricted sandbox may need to allow that.

### What lives where

- `test/unit.test.mjs` — configuration, tokens, search, tree, links, audit, diff, tasks, `knowledge-card/v1` and `source-shard/v1` parsing.
- `test/setup.test.mjs` — the managed `cordis.patch.yml` block, HTTP connector setup and ACLs.
- `test/http.test.mjs` — Streamable HTTP, bearer auth, sessions, `/health`, and the 18- and 29-tool sets.
- `test/protocol.test.mjs` — a real MCP client over stdio against a test double of Wiki.js: reads, writes, move, restore, delete, tasks, `wiki_knowledge_*` knowledge tools and `wiki_code_*` cold-code tools (including shard boundaries, SHA-256, errors and single-flight).
- `test/live.test.mjs` — optional live test. It picks an available page through `wiki_tree` itself and does not depend on specific wiki content.

## Tests and docs

- **Synthetic data only.** Never put real tokens, passwords, names, internal hosts, absolute personal paths or real wiki content into tests, examples, issues or screenshots.
- Build fake tokens at runtime from obviously dummy parts. Do not copy values from `secrets/` or `~/.wikijs-agent-memory/`.
- Use only reserved example domains (`example.com`, `example.test`, `example.org`) or `localhost` in URLs.
- The live test must discover its data in the wiki or read it from environment variables, never hardcode private pages.
- Changed behaviour? Update `README.md`, `README.en.md` and `CHANGELOG.md`. Changed trust boundaries? Update `SECURITY.md` and `docs/threat-model.md`.

## Code style

- TypeScript, ESM, Node.js 24. Sources live in `src/`, tests in `test/`.
- Add new runtime dependencies deliberately and pin exact versions; existing ones are already pinned without ranges.
- Keep GraphQL statements in the source. Arbitrary GraphQL and access outside the allowed write prefixes are not accepted.
- Token values never go into logs or responses. For new errors, check that the secret does not leak into the message.
- A write tool validates the path, requires `expected_updated_at` (and `confirm` for deletion), saves a backup before changing anything and re-reads the page afterwards.
- A new tool declares `inputSchema` and `outputSchema`, returns `structuredContent` alongside text, and is covered by a protocol test.
- Keep functions short, write clear error messages in Russian, and comment only non-obvious constraints and reasons.

## Security

Do not open a public issue for a vulnerability. [SECURITY.md](SECURITY.md) explains private reporting and scope. Use only synthetic data in tests and reports.

## Before a pull request

- [ ] tests are added or updated, and `npm test` is green;
- [ ] live checks were run against a test wiki when the protocol or transport changed;
- [ ] no real tokens, paths, internal addresses or wiki content in the diff, tests or docs;
- [ ] no unjustified new runtime dependencies; versions are pinned exactly;
- [ ] `README.md`, `README.en.md` and `CHANGELOG.md` are up to date;
- [ ] `SECURITY.md` and the threat model are updated when trust boundaries change;
- [ ] Windows scripts follow `.gitattributes` and were tested in PowerShell 5.1 and 7.

## Issues and ideas

Bug reports and feature ideas have templates in `.github/ISSUE_TEMPLATE/`. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Code of Conduct

Participation is governed by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
