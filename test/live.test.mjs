/**
 * Необязательный живой тест против настоящей Wiki.js. Запускается только с WIKIJS_LIVE=1.
 * Адрес и токен берутся из окружения (WIKIJS_URL, WIKIJS_TOKEN или WIKIJS_TOKEN_FILE)
 * либо из настроек по умолчанию. Тест не зависит от конкретных страниц вики: он выбирает
 * первую доступную страницу из wiki_tree и проверяет только общие свойства ответов.
 * Значение токена не печатается.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import { loadConfig, SERVER_NAME, SERVER_VERSION } from '../dist/config.js';
import { resolveToken } from '../dist/token.js';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const SKIP = process.env.WIKIJS_LIVE !== '1';

function textOf(result) {
  return result.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n');
}

test('живая Wiki.js через MCP: чтение, статус, ресурсы; токен не утекает', { skip: SKIP }, async () => {
  const config = loadConfig(process.env);
  const token = resolveToken({ tokenFromEnv: config.tokenFromEnv, tokenFile: config.tokenFile });
  assert.ok(token.length > 20, 'токен для живого теста должен быть непустым');

  const childEnv = {
    ...getDefaultEnvironment(),
    WIKIJS_URL: config.endpoint,
    WIKIJS_LOCALE: config.locale,
    WIKIJS_INDEX_FILE: 'off',
    WIKIJS_PREFETCH: '0',
    WIKIJS_DEBUG: '1',
  };
  if (config.tokenFromEnv !== undefined) childEnv.WIKIJS_TOKEN = token;
  else childEnv.WIKIJS_TOKEN_FILE = config.tokenFile;

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(ROOT, 'dist', 'index.js')],
    cwd: ROOT,
    env: childEnv,
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
  const client = new Client({ name: 'wikijs-agent-memory-live-test', version: '0.0.1' });
  await client.connect(transport);
  const outputs = [];
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'wiki_audit', 'wiki_code_outline', 'wiki_code_read', 'wiki_code_search', 'wiki_diff', 'wiki_history',
      'wiki_knowledge_get', 'wiki_knowledge_related', 'wiki_knowledge_search',
      'wiki_links', 'wiki_read', 'wiki_read_many', 'wiki_recent', 'wiki_related', 'wiki_search', 'wiki_status', 'wiki_tags', 'wiki_tree',
    ]);
    for (const tool of tools) assert.ok(tool.outputSchema !== undefined, `${tool.name} должен объявлять outputSchema`);

    const status = await client.callTool({ name: 'wiki_status', arguments: {} });
    assert.notEqual(status.isError, true, textOf(status));
    outputs.push(textOf(status));
    const statusPayload = status.structuredContent;
    assert.equal(statusPayload.server, SERVER_NAME);
    assert.equal(statusPayload.version, SERVER_VERSION);
    assert.equal(statusPayload.locale, config.locale);
    assert.equal(statusPayload.wiki.reachable, true);
    assert.equal(typeof statusPayload.wiki.pages, 'number');
    assert.equal(typeof statusPayload.wiki.latencyMs, 'number');
    assert.ok(statusPayload.wiki.latencyMs >= 0);
    assert.equal(statusPayload.write.enabled, false, 'живой тест запускает сервер без WIKIJS_WRITE');
    assert.match(textOf(status), /Wiki\.js: доступна, ответ \d+ мс/);
    assert.equal(JSON.stringify(statusPayload).includes(token), false);

    const tree = await client.callTool({ name: 'wiki_tree', arguments: {} });
    assert.notEqual(tree.isError, true, textOf(tree));
    outputs.push(textOf(tree));
    const pages = tree.structuredContent.pages;
    assert.ok(Array.isArray(pages));
    assert.equal(tree.structuredContent.count, pages.length);

    const recent = await client.callTool({ name: 'wiki_recent', arguments: { limit: 3 } });
    assert.notEqual(recent.isError, true, textOf(recent));
    assert.ok(Array.isArray(recent.structuredContent.pages));

    const tags = await client.callTool({ name: 'wiki_tags', arguments: {} });
    assert.notEqual(tags.isError, true, textOf(tags));
    assert.ok(Array.isArray(tags.structuredContent.tags));

    const search = await client.callTool({ name: 'wiki_search', arguments: { query: process.env.WIKIJS_LIVE_QUERY || 'wiki', limit: 5 } });
    assert.notEqual(search.isError, true, textOf(search));
    assert.equal(typeof search.structuredContent.totalMatched, 'number');
    assert.ok(Array.isArray(search.structuredContent.results));

    const missing = await client.callTool({ name: 'wiki_read', arguments: { path: '__wikijs_agent_memory_missing_page__' } });
    assert.equal(missing.isError, true);
    assert.match(textOf(missing), /не найдена|не опубликована/);
    outputs.push(textOf(missing));

    if (pages.length > 0) {
      const first = pages[0];
      const read = await client.callTool({ name: 'wiki_read', arguments: { path: first.path, max_chars: 500 } });
      assert.notEqual(read.isError, true, textOf(read));
      outputs.push(textOf(read));
      assert.equal(read.structuredContent.path, first.path);
      assert.equal(typeof read.structuredContent.content, 'string');
      assert.ok(Array.isArray(read.structuredContent.outline));

      const links = await client.callTool({ name: 'wiki_links', arguments: { path: first.path } });
      assert.notEqual(links.isError, true, textOf(links));
      assert.equal(links.structuredContent.path, first.path);
      assert.ok(Array.isArray(links.structuredContent.links));
      assert.ok(Array.isArray(links.structuredContent.backlinks));

      const audit = await client.callTool({ name: 'wiki_audit', arguments: { stale_days: 3650 } });
      assert.notEqual(audit.isError, true, textOf(audit));
      assert.equal(audit.structuredContent.staleDays, 3650);
      assert.ok(Array.isArray(audit.structuredContent.brokenLinks));
    }

    const templates = await client.listResourceTemplates();
    assert.ok(templates.resourceTemplates.some((tpl) => tpl.uriTemplate === 'wikijs://page/{path}'));
    const resources = await client.listResources();
    assert.ok(resources.resources.some((resource) => resource.uri === 'wikijs://tree'));
    const prompts = await client.listPrompts();
    assert.deepEqual(prompts.prompts.map((prompt) => prompt.name).sort(), ['wiki_answer', 'wiki_compare', 'wiki_summary']);

    const combined = outputs.join('\n') + stderr;
    assert.equal(combined.includes(token), false, 'значение токена не должно попадать в вывод инструментов или stderr');
  } finally {
    await client.close();
  }
});
