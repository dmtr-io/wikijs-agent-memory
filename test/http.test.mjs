/** HTTP-транспорт MCP: Streamable HTTP, Bearer-авторизация, сессии и health. */
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadConfig } from '../dist/config.js';
import { startHttpServer } from '../dist/http.js';
import { WikiClient } from '../dist/wiki.js';

const TOKEN = ['dummy', 'http', 'bearer', '0123456789abcdef'].join('-');
const WIKI_TOKEN = ['dummy', 'wiki', 'value', '0123456789abcdef'].join('-');
const WRONG_TOKEN = ['wrong', 'value', '0123456789'].join('-');

function fakeFetch() {
  return async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    const query = String(body.query ?? '');
    const reply = (payload) => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
    if (query.includes('list(locale:')) return reply({ data: { pages: { list: [] } } });
    if (query.includes('singleByPath')) return reply({ errors: [{ message: 'This page does not exist.' }], data: { pages: { singleByPath: null } } });
    if (query.includes('pages { single(') || query.includes('single(id:')) return reply({ data: { pages: { single: null } } });
    return reply({ errors: [{ message: `unexpected query in http test: ${query.slice(0, 40)}` }] });
  };
}

function makeClient(env = {}) {
  const config = loadConfig({
    WIKIJS_URL: 'http://127.0.0.1:9/graphql',
    WIKIJS_TOKEN: WIKI_TOKEN,
    WIKIJS_TOKEN_FILE: path.join(os.tmpdir(), 'wikijs-agent-memory-nonexistent', 'token.txt'),
    WIKIJS_INDEX_FILE: 'off',
    WIKIJS_WRITE: '1',
    WIKIJS_HTTP_TOKEN_FILE: path.join(os.tmpdir(), 'wikijs-agent-memory-nonexistent', 'http.token'),
    ...env,
  });
  const client = new WikiClient({ config, fetchImpl: fakeFetch() });
  return { config, client };
}

async function withHttpServer(env, run) {
  const { config, client } = makeClient(env);
  const running = await startHttpServer({ client, config, token: TOKEN, host: '127.0.0.1', port: 0, sessionIdleMs: 0 });
  try {
    await run(running, config, client);
  } finally {
    await running.close();
  }
}

test('HTTP MCP: /health без секретов, авторизация Bearer и понятные ошибки', async () => {
  await withHttpServer({}, async (running) => {
    const health = await fetch(`http://127.0.0.1:${running.port}/health`);
    assert.equal(health.status, 200);
    const info = await health.json();
    assert.equal(info.status, 'ok');
    assert.equal(info.version, '2.3.0');
    assert.equal(info.transport, 'streamable-http');
    assert.equal(info.mode, 'write');
    assert.equal(info.auth, 'bearer');
    assert.equal(JSON.stringify(info).includes(TOKEN), false);
    assert.equal(JSON.stringify(info).includes(WIKI_TOKEN), false);

    const initialize = {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'probe', version: '0.0.1' } },
    };
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    const noAuth = await fetch(running.url, { method: 'POST', headers, body: JSON.stringify(initialize) });
    assert.equal(noAuth.status, 401);
    assert.match(noAuth.headers.get('www-authenticate') ?? '', /Bearer/);
    assert.equal((await noAuth.json()).error.code, -32001);
    const wrong = await fetch(running.url, { method: 'POST', headers: { ...headers, Authorization: `Bearer ${WRONG_TOKEN}` }, body: JSON.stringify(initialize) });
    assert.equal(wrong.status, 401);
    const wrongScheme = await fetch(running.url, { method: 'POST', headers: { ...headers, Authorization: `Basic ${TOKEN}` }, body: JSON.stringify(initialize) });
    assert.equal(wrongScheme.status, 401);

    const unknownPath = await fetch(`http://127.0.0.1:${running.port}/other`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    assert.equal(unknownPath.status, 404);
    const noSessionGet = await fetch(running.url, { method: 'GET', headers: { Authorization: `Bearer ${TOKEN}`, accept: 'text/event-stream' } });
    assert.equal(noSessionGet.status, 400);
    const unknownSession = await fetch(running.url, {
      method: 'POST', headers: { ...headers, Authorization: `Bearer ${TOKEN}`, 'mcp-session-id': '00000000-0000-0000-0000-000000000000' }, body: JSON.stringify(initialize),
    });
    assert.equal(unknownSession.status, 404);
    assert.equal((await unknownSession.json()).error.message, 'Session not found');
  });
});

test('HTTP MCP: клиент по URL проходит initialize, tools/list, resources/prompts и вызов инструмента', async () => {
  await withHttpServer({}, async (running) => {
    const transport = new StreamableHTTPClientTransport(new URL(running.url), {
      requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
    });
    const client = new Client({ name: 'http-test-client', version: '0.0.1' });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      assert.equal(tools.length, 29, 'HTTP-сервер в режиме записи отдаёт 29 инструментов');
      assert.ok(tools.some((tool) => tool.name === 'wiki_create'));
      assert.ok(tools.some((tool) => tool.name === 'wiki_task_claim'));
      assert.ok(tools.some((tool) => tool.name === 'wiki_move'));
      assert.ok(tools.some((tool) => tool.name === 'wiki_delete'));
      assert.ok(tools.some((tool) => tool.name === 'wiki_restore'));
      const prompts = await client.listPrompts();
      assert.deepEqual(prompts.prompts.map((prompt) => prompt.name).sort(), ['wiki_answer', 'wiki_compare', 'wiki_summary']);
      const tree = await client.callTool({ name: 'wiki_tree', arguments: {} });
      assert.notEqual(tree.isError, true);
      assert.equal(tree.structuredContent.count, 0);
      assert.equal(tree.structuredContent.locale, 'ru');
      assert.match(tree.content[0].text, /нет опубликованных страниц/);
      const status = await client.callTool({ name: 'wiki_status', arguments: {} });
      assert.notEqual(status.isError, true);
      assert.equal(status.structuredContent.write.enabled, true);
      const health = await (await fetch(`http://127.0.0.1:${running.port}/health`)).json();
      assert.ok(health.sessions >= 1, 'сессия зарегистрирована после initialize');
    } finally {
      await transport.terminateSession();
      await client.close();
    }
    // после DELETE сессия должна освободиться
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const health = await (await fetch(`http://127.0.0.1:${running.port}/health`)).json();
      if (health.sessions === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const after = await (await fetch(`http://127.0.0.1:${running.port}/health`)).json();
    assert.equal(after.sessions, 0);
  });
});

test('HTTP MCP: два независимых клиента работают параллельно; read-only режим отдаёт 18 инструментов', async () => {
  await withHttpServer({}, async (running) => {
    const connect = async (name) => {
      const transport = new StreamableHTTPClientTransport(new URL(running.url), {
        requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
      });
      const client = new Client({ name, version: '0.0.1' });
      await client.connect(transport);
      return client;
    };
    const first = await connect('device-one');
    const second = await connect('device-two');
    try {
      const [one, two] = await Promise.all([first.listTools(), second.listTools()]);
      assert.equal(one.tools.length, 29);
      assert.equal(two.tools.length, 29);
      const [a, b] = await Promise.all([
        first.callTool({ name: 'wiki_search', arguments: { query: 'что-нибудь', locale: 'ru' } }),
        second.callTool({ name: 'wiki_task_list', arguments: {} }),
      ]);
      assert.notEqual(a.isError, true);
      assert.equal(a.structuredContent.totalMatched, 0);
      assert.notEqual(b.isError, true);
      assert.equal(b.structuredContent.total, 0);
    } finally {
      await first.close();
      await second.close();
    }
  });

  await withHttpServer({ WIKIJS_WRITE: '0' }, async (running) => {
    const health = await (await fetch(`http://127.0.0.1:${running.port}/health`)).json();
    assert.equal(health.mode, 'readonly');
    const transport = new StreamableHTTPClientTransport(new URL(running.url), {
      requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
    });
    const client = new Client({ name: 'http-readonly-client', version: '0.0.1' });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      assert.equal(tools.length, 18);
      assert.equal(tools.some((tool) => tool.name.startsWith('wiki_task_') || ['wiki_create', 'wiki_update', 'wiki_append', 'wiki_move', 'wiki_delete', 'wiki_restore'].includes(tool.name)), false);
    } finally {
      await client.close();
    }
  });
});
