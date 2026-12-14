# Contributing

Thanks for your interest in `wikijs-agent-memory`, a Node.js/TypeScript MCP server for Wiki.js. It reads pages through GraphQL, can write and keep task memory only when explicitly enabled, and supports stdio and Streamable HTTP transports.

If you use an AI assistant, give it [AGENTS.md](AGENTS.md) first: it contains the commands, source map, security invariants and definition of done.

[Русский](CONTRIBUTING.md) · English

## Setup

- Node.js 24 or newer. Windows also needs PowerShell and .NET Framework 4 (`csc.exe`) to verify the autostart launcher.
- Install locked dependencies with `npm ci`.

```powershell
npm ci
npm run build
npm test
```

`npm test` builds TypeScript and runs unit tests, DSH profile patch tests, HTTP transport tests and MCP protocol tests against a fake Wiki.js. The live test is skipped by default. To run it, provide a real test wiki:

```powershell
$env:WIKIJS_LIVE = '1'
$env:WIKIJS_URL = 'https://wiki.example.com/graphql'
$env:WIKIJS_TOKEN_FILE = "$HOME\.wikijs-agent-memory\token"
$env:WIKIJS_LIVE_QUERY = 'wiki'
npm run test:live
```

Tests on Windows spawn child processes (`node`, `powershell.exe` for ACLs). A restricted sandbox may need to allow that.

## Tests and documentation

- **Synthetic data only.** Never put real tokens, passwords, personal data, private hosts, absolute personal paths or real wiki content into tests, examples, issues or screenshots.
- Build fake tokens at runtime from obviously dummy parts. Do not copy values from `secrets/` or `~/.wikijs-agent-memory/`.
- Use reserved example domains (`example.com`, `example.test`, `example.org`) or `localhost` in examples.
- The live test must discover its data from the wiki or environment variables, without hardcoding private pages.
- Update `README.md`, `README.en.md` and `CHANGELOG.md` when behaviour changes.
- Update `SECURITY.md` and `docs/threat-model.md` when the security model changes.

## Code style

- TypeScript, ESM, Node.js 24. Sources live in `src/`, tests in `test/`.
- Add runtime dependencies deliberately and pin exact versions. Existing runtime dependencies are exact.
- Keep GraphQL statements in source code. Do not add arbitrary GraphQL execution or access outside the allowed write prefixes.
- Never log or return token values; add tests proving new errors do not leak secrets.
- Write tools must validate the path, require `expected_updated_at` (and `confirm` for deletion), save a backup before changing anything and re-read the page afterwards.
- A new tool declares `inputSchema` and `outputSchema`, returns `structuredContent` plus text, and is covered by a protocol test.

## Security

Do not open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md) for private reporting and scope. Use only synthetic data in reports.

## Pull request checklist

- [ ] tests added or updated;
- [ ] `npm test` is green;
- [ ] live checks run against a test wiki when protocol or transport changes;
- [ ] no real tokens, paths, internal addresses or wiki content in the diff, tests or docs;
- [ ] no unjustified new runtime dependencies; exact versions are pinned;
- [ ] `README.md`, `README.en.md` and `CHANGELOG.md` are updated;
- [ ] `SECURITY.md` and the threat model are updated when trust boundaries change.

## Issues

Use the templates in `.github/ISSUE_TEMPLATE/`. Report security problems privately as described in [SECURITY.md](SECURITY.md).

## Code of Conduct

Participation is governed by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
