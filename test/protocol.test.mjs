import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const TOKEN = ['test', 'placeholder', 'local', '00000000000000000000'].join('-');

const PAGES = [
  {
    id: 1, path: 'Пример/Работа/Индекс', title: 'Демо-раздел: примеры и заметки', description: 'Оглавление раздела',
    locale: 'ru', isPublished: true, updatedAt: '2026-12-08T12:34:27.473Z', tags: ['работа', 'индекс'],
    content: '# Демо-раздел\n\nЗдесь лежат шпаргалки. Бэкап описан в отдельной странице.',
  },
  {
    id: 2, path: 'Пример/Работа/Шпаргалка_Бэкап', title: 'Шпаргалка: бэкап и восстановление PostgreSQL для Wiki.js', description: 'Как забэкапить',
    locale: 'ru', isPublished: true, updatedAt: '2026-12-08T12:32:30.430Z', tags: ['postgresql', 'wikijs', 'backup'],
    content: '# Бэкап\n\npg_dumpall сохраняет все базы. Проверьте восстановление.\n\n## Восстановление\n\npsql восстанавливает дамп.\n\n## Проверка\n\nСверьте число страниц.\n\nСм. [Индекс полки](Пример/Работа/Индекс) и [внешний сайт](https://example.org/docs).\n\nВ коде это не ссылка: `[пример](Пример/Софт/1С/FAQ)`.',
  },
  {
    id: 3, path: 'Пример/Софт/1С/FAQ', title: 'Полезные ссылки по 1С', description: '',
    locale: 'ru', isPublished: true, updatedAt: '2026-03-20T06:00:28.053Z', tags: ['1с'],
    content: '# Ссылки\n\nИндексирование и оптимизация запросов.\n\n## Длинный раздел\n\n'
      + Array.from({ length: 24 }, (_, index) => `Строка ${index + 1}: обычный текст для проверки окна чтения.`).join('\n')
      + '\n\n## Хвост\n\nФИНАЛЬНАЯ_МЕТКА_ХВОСТА.',
  },
  {
    id: 9, path: 'Пример/Черновик', title: 'Черновик', description: '',
    locale: 'ru', isPublished: false, updatedAt: '2026-01-01T00:00:00.000Z', tags: [],
    content: 'секретный черновик',
  },
  {
    id: 30, path: 'Work/Index', title: 'Work shelf', description: 'English index',
    locale: 'en', isPublished: true, updatedAt: '2026-12-05T00:00:00.000Z', tags: ['work', 'docs'],
    content: '# Work shelf\n\nEnglish notes about backup and restore.',
  },
];

const HISTORY = {
  2: {
    trail: [
      { versionId: 22, versionDate: '2026-12-07T10:00:00.000Z', authorId: 1, authorName: 'Administrator', actionType: 'edit' },
      { versionId: 21, versionDate: '2026-12-06T10:00:00.000Z', authorId: 1, authorName: 'Administrator', actionType: 'initial' },
    ],
    contents: {
      21: '# Бэкап\n\nСтарый текст: pg_dumpall сохраняет базы.\n\n## Восстановление\n\npsql восстанавливает дамп.',
      22: '# Бэкап\n\npg_dumpall сохраняет все базы. Проверьте восстановление.\n\n## Восстановление\n\npsql восстанавливает дамп.\n\n## Проверка\n\nСверьте число страниц.',
    },
  },
};

const stripContent = ({ content, ...rest }) => rest;

function startFakeWiki(initialPages, { truncatedListAt = null } = {}) {
  const store = initialPages === undefined ? PAGES : structuredClone(initialPages);
  const histories = structuredClone(HISTORY);
  let nextId = store.reduce((max, page) => Math.max(max, page.id), 0) + 1;
  let tick = 0;
  const stamp = () => new Date(Date.UTC(2026, 11, 14, 16, 0, 0) + (++tick) * 1000).toISOString();
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ url: req.url, method: req.method, auth: req.headers.authorization, body });
    const reply = (value) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      reply({ errors: [{ message: 'Forbidden' }] });
      return;
    }
    const { query, variables } = JSON.parse(body);
    if (query.includes('pages { create(')) {
      if (store.some((page) => page.path === variables.path && page.locale === variables.locale)) {
        reply({ data: { pages: { create: { responseResult: { succeeded: false, errorCode: 2300, message: 'Page already exists' }, page: null } } } });
        return;
      }
      const id = nextId;
      nextId += 1;
      store.push({
        id, path: variables.path, title: variables.title, description: variables.description, locale: variables.locale,
        isPublished: variables.isPublished, updatedAt: stamp(), tags: [...(variables.tags ?? [])], content: variables.content,
      });
      reply({ data: { pages: { create: { responseResult: { succeeded: true, errorCode: 0, message: 'Page created successfully.' }, page: { id } } } } });
      return;
    }
    if (query.includes('pages { update(id:')) {
      const page = store.find((item) => item.id === Number(variables.id));
      if (page === undefined) {
        reply({ data: { pages: { update: { responseResult: { succeeded: false, errorCode: 2300, message: 'Page not found' } } } } });
        return;
      }
      page.title = variables.title;
      page.content = variables.content;
      page.description = variables.description;
      page.tags = [...(variables.tags ?? [])];
      page.isPublished = variables.isPublished;
      page.path = variables.path;
      page.locale = variables.locale;
      page.updatedAt = stamp();
      reply({ data: { pages: { update: { responseResult: { succeeded: true, errorCode: 0, message: 'Page updated successfully.' } } } } });
      return;
    }
    if (query.includes('pages { move(')) {
      const page = store.find((item) => item.id === Number(variables.id));
      if (page === undefined) {
        reply({ data: { pages: { move: { responseResult: { succeeded: false, errorCode: 2300, message: 'Page not found' } } } } });
        return;
      }
      const occupied = store.some((item) => item.id !== page.id && item.path === variables.destinationPath && item.locale === variables.destinationLocale);
      if (occupied) {
        reply({ data: { pages: { move: { responseResult: { succeeded: false, errorCode: 2301, message: 'Destination path already exists' } } } } });
        return;
      }
      page.path = variables.destinationPath;
      page.locale = variables.destinationLocale;
      page.updatedAt = stamp();
      reply({ data: { pages: { move: { responseResult: { succeeded: true, errorCode: 0, message: 'Page has been moved.' } } } } });
      return;
    }
    if (query.includes('pages { delete(')) {
      const index = store.findIndex((item) => item.id === Number(variables.id));
      if (index === -1) {
        reply({ data: { pages: { delete: { responseResult: { succeeded: false, errorCode: 2300, message: 'Page not found' } } } } });
        return;
      }
      store.splice(index, 1);
      reply({ data: { pages: { delete: { responseResult: { succeeded: true, errorCode: 0, message: 'Page has been deleted.' } } } } });
      return;
    }
    const aliases = [...query.matchAll(/(p\d+):\s*single\(id:(\d+)\)/g)];
    if (aliases.length > 0) {
      const resultPages = {};
      for (const [, alias, id] of aliases) {
        const page = store.find((p) => p.id === Number(id));
        resultPages[alias] = page ? { ...page, tags: page.tags.map((tag) => ({ tag, title: tag })) } : null;
      }
      reply({ data: { pages: resultPages } });
      return;
    }
    if (query.includes('singleByPath')) {
      const page = store.find((p) => p.path === variables.path && p.locale === variables.locale);
      if (!page) { reply({ errors: [{ message: 'This page does not exist.' }], data: { pages: { singleByPath: null } } }); return; }
      reply({ data: { pages: { singleByPath: { ...page, tags: page.tags.map((tag) => ({ tag, title: tag })) } } } });
      return;
    }
    if (query.includes('single(id:')) {
      const page = store.find((p) => p.id === variables.id);
      reply({ data: { pages: { single: page ? { ...page, tags: page.tags.map((tag) => ({ tag, title: tag })) } : null } } });
      return;
    }
    if (query.includes('history(id:')) {
      const entry = histories[variables.id] ?? { trail: [] };
      const size = Number(variables.offsetSize ?? 20);
      const from = Number(variables.offsetPage ?? 0) * size;
      reply({ data: { pages: { history: { total: entry.trail.length, trail: entry.trail.slice(from, from + size) } } } });
      return;
    }
    if (query.includes('version(pageId:')) {
      const content = histories[variables.pageId]?.contents?.[variables.versionId];
      const page = store.find((p) => p.id === variables.pageId);
      reply({
        data: {
          pages: {
            version: content === undefined ? null : {
              action: 'updated', authorId: '1', authorName: 'Administrator', content, contentType: 'markdown',
              createdAt: '2026-12-08T00:00:00.000Z', versionDate: '2026-12-07T10:00:00.000Z', description: '', editor: 'markdown',
              isPrivate: false, isPublished: true, locale: 'ru', pageId: variables.pageId, path: page?.path ?? '', tags: [],
              title: page?.title ?? '', versionId: variables.versionId,
            },
          },
        },
      });
      return;
    }
    if (query.includes('list(locale:')) {
      let listed = store.filter((page) => variables.locale === undefined || page.locale === variables.locale);
      // Воспроизводит Wiki.js: pages.list с limit отдаёт только страницы до id включительно.
      if (truncatedListAt !== null && /\blimit:\s*\d+/u.test(query)) {
        listed = listed.filter((page) => page.id <= truncatedListAt);
      }
      reply({ data: { pages: { list: listed.map(stripContent) } } });
      return;
    }
    reply({ errors: [{ message: 'Unexpected query in test: ' + query.slice(0, 60) }] });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, pages: store, histories, port: server.address().port })));
}

async function startClient(port, extraEnv = {}) {
  const env = {
    ...getDefaultEnvironment(),
    WIKIJS_URL: `http://127.0.0.1:${port}/graphql`,
    WIKIJS_TOKEN: TOKEN,
    WIKIJS_CACHE_TTL_MS: '50',
    WIKIJS_INDEX_FILE: 'off',
    ...extraEnv,
  };
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(ROOT, 'dist', 'index.js')],
    cwd: ROOT,
    env,
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
  const client = new Client({ name: 'wikijs-agent-memory-test', version: '0.0.1' });
  await client.connect(transport);
  return { client, transport, getStderr: () => stderr };
}

function textOf(result) {
  return result.content.filter((block) => block.type === 'text').map((block) => block.text).join('\n');
}

test('MCP-протокол: инструменты, поиск, чтение, ошибки и отсутствие утечки токена', async (t) => {
  const fake = await startFakeWiki();
  const { client, getStderr } = await startClient(fake.port);
  try {
    await t.test('tools/list: восемнадцать инструментов только для чтения', async () => {
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((tool) => tool.name).sort(), [
        'wiki_audit', 'wiki_code_outline', 'wiki_code_read', 'wiki_code_search', 'wiki_diff', 'wiki_history',
        'wiki_knowledge_get', 'wiki_knowledge_related', 'wiki_knowledge_search',
        'wiki_links', 'wiki_read', 'wiki_read_many', 'wiki_recent', 'wiki_related', 'wiki_search', 'wiki_status', 'wiki_tags', 'wiki_tree',
      ]);
      for (const tool of tools) {
        assert.equal(tool.annotations?.readOnlyHint, true);
        assert.equal(tool.annotations?.destructiveHint, false);
        assert.ok(tool.description.length > 20);
      }
    });

    await t.test('wiki_tree: дерево и точные пути', async () => {
      const result = await client.callTool({ name: 'wiki_tree', arguments: {} });
      assert.notEqual(result.isError, true);
      const text = textOf(result);
      assert.match(text, /Пример\//);
      assert.match(text, /Демо-раздел: примеры и заметки · Пример\/Работа\/Индекс/);
      assert.match(text, /Опубликованных страниц в дереве: 3/);
      assert.equal(text.includes('Черновик'), false);
      const scoped = await client.callTool({ name: 'wiki_tree', arguments: { root: 'Пример/Работа' } });
      const scopedText = textOf(scoped);
      assert.equal(scopedText.includes('1С'), false);
      assert.match(scopedText, /Шпаргалка_Бэкап/);
    });

    await t.test('wiki_search: находит по тексту, отдаёт JSON и сниппеты', async () => {
      const result = await client.callTool({ name: 'wiki_search', arguments: { query: 'бэкап' } });
      const text = textOf(result);
      assert.notEqual(result.isError, true, text);
      const payload = JSON.parse(text.split('\n\n')[0]);
      assert.equal(payload.query, 'бэкап');
      assert.equal(payload.totalMatched, 2);
      assert.equal(payload.allTermsMatched, 2);
      assert.deepEqual(payload.terms, ['бэкап']);
      assert.equal(payload.results[0].path, 'Пример/Работа/Шпаргалка_Бэкап');
      assert.equal(payload.results[0].matchedTerms, 1);
      assert.ok(payload.results.some((hit) => hit.path.endsWith('/Индекс') && hit.snippets.some((s) => s.toLowerCase().includes('бэкап'))));
      assert.match(text, /wiki_read\(path\)/);
      assert.equal(text.includes('секретный черновик'), false);
    });

    await t.test('wiki_search: естественный запрос даёт частичные совпадения с пометкой', async () => {
      const result = await client.callTool({ name: 'wiki_search', arguments: { query: 'забэкапить kubernetes' } });
      const text = textOf(result);
      assert.notEqual(result.isError, true, text);
      const payload = JSON.parse(text.split('\n\n')[0]);
      assert.equal(payload.allTermsMatched, 0);
      assert.ok(payload.totalMatched >= 1);
      assert.equal(payload.results[0].id, 2);
      assert.match(text, /частичные совпадения/);
    });

    await t.test('wiki_search: черновик не находится даже по своему тексту', async () => {
      const result = await client.callTool({ name: 'wiki_search', arguments: { query: 'секретный' } });
      assert.notEqual(result.isError, true, textOf(result));
      const payload = JSON.parse(textOf(result).split('\n\n')[0]);
      assert.equal(payload.totalMatched, 0);
      const scoped = await client.callTool({ name: 'wiki_search', arguments: { query: 'бэкап', root: 'Пример/Работа' } });
      assert.equal(JSON.parse(textOf(scoped).split('\n\n')[0]).totalMatched, 2);
    });

    await t.test('wiki_search: операторы запроса, фильтры и подсказки', async () => {
      const phrase = await client.callTool({ name: 'wiki_search', arguments: { query: '"демо-раздел"' } });
      assert.notEqual(phrase.isError, true, textOf(phrase));
      assert.equal(phrase.structuredContent.totalMatched, 1);
      assert.equal(phrase.structuredContent.results[0].id, 1);
      assert.deepEqual(phrase.structuredContent.terms, ['демо-раздел']);
      assert.ok(phrase.structuredContent.results[0].snippets.some((snippet) => /демо-раздел/iu.test(snippet)));

      const either = await client.callTool({ name: 'wiki_search', arguments: { query: 'бэкап OR индексирование' } });
      assert.notEqual(either.isError, true, textOf(either));
      assert.equal(either.structuredContent.totalMatched, 3);
      assert.deepEqual(either.structuredContent.terms, ['бэкап', 'индексирование']);
      assert.ok(either.structuredContent.results.some((hit) => hit.id === 3));
      assert.match(textOf(either), new RegExp(`"totalMatched":3`));

      const excluded = await client.callTool({ name: 'wiki_search', arguments: { query: 'бэкап -postgresql' } });
      assert.notEqual(excluded.isError, true, textOf(excluded));
      assert.equal(excluded.structuredContent.totalMatched, 1);
      assert.deepEqual(excluded.structuredContent.results.map((hit) => hit.id), [1]);

      const byTag = await client.callTool({ name: 'wiki_search', arguments: { query: 'tag:wikijs' } });
      assert.notEqual(byTag.isError, true, textOf(byTag));
      assert.equal(byTag.structuredContent.totalMatched, 1);
      assert.equal(byTag.structuredContent.allTermsMatched, 1);
      assert.deepEqual(byTag.structuredContent.results.map((hit) => hit.id), [2]);
      assert.deepEqual(byTag.structuredContent.terms, []);
      assert.equal(byTag.structuredContent.results[0].matchedIn.includes('filter'), true);

      const byPath = await client.callTool({ name: 'wiki_search', arguments: { query: 'path:Пример/Работа бэкап' } });
      assert.notEqual(byPath.isError, true, textOf(byPath));
      assert.equal(byPath.structuredContent.totalMatched, 2);
      assert.equal(byPath.structuredContent.suggestions.length, 0);
      assert.equal(byPath.structuredContent.synonymsUsed.length, 0);

      const typo = await client.callTool({ name: 'wiki_search', arguments: { query: 'индексировпние' } });
      assert.notEqual(typo.isError, true, textOf(typo));
      assert.equal(typo.structuredContent.totalMatched, 0);
      assert.ok(typo.structuredContent.suggestions.includes('индексирование'), `подсказки: ${typo.structuredContent.suggestions.join(', ')}`);
      assert.match(textOf(typo), /Возможно, вы имели в виду: .*индексирование/);
      const draftOnly = await client.callTool({ name: 'wiki_search', arguments: { query: 'черновик' } });
      assert.notEqual(draftOnly.isError, true, textOf(draftOnly));
      assert.equal(draftOnly.structuredContent.totalMatched, 0);
    });

    await t.test('wiki_read: по пути и по id, с метаданными', async () => {
      const byPath = await client.callTool({ name: 'wiki_read', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап' } });
      assert.notEqual(byPath.isError, true);
      const text = textOf(byPath);
      assert.match(text, /^# Шпаргалка: бэкап и восстановление PostgreSQL для Wiki.js/);
      assert.match(text, /path: Пример\/Работа\/Шпаргалка_Бэкап/);
      assert.match(text, /pg_dumpall/);
      const byId = await client.callTool({ name: 'wiki_read', arguments: { id: 2 } });
      assert.equal(textOf(byId), text);
      const withSlashes = await client.callTool({ name: 'wiki_read', arguments: { path: '/Пример/Работа/Индекс/' } });
      assert.match(textOf(withSlashes), /Демо-раздел/);
    });

    await t.test('wiki_read: понятные ошибки без утечек', async () => {
      const missing = await client.callTool({ name: 'wiki_read', arguments: { path: 'Пример/Нет/Такой' } });
      assert.equal(missing.isError, true);
      assert.match(textOf(missing), /Страница не найдена/);
      const neither = await client.callTool({ name: 'wiki_read', arguments: {} });
      assert.equal(neither.isError, true);
      assert.match(textOf(neither), /Укажите path или id/);
      const draft = await client.callTool({ name: 'wiki_read', arguments: { path: 'Пример/Черновик' } });
      assert.equal(draft.isError, true);
      assert.match(textOf(draft), /не опубликована/);
      const badId = await client.callTool({ name: 'wiki_read', arguments: { id: 999 } });
      assert.equal(badId.isError, true);
      assert.match(textOf(badId), /не найдена/);
    });

    await t.test('structuredContent: типизированный результат у всех трёх инструментов', async () => {
      const { tools } = await client.listTools();
      for (const tool of tools) assert.ok(tool.outputSchema !== undefined, `${tool.name} должен объявлять outputSchema`);

      const tree = await client.callTool({ name: 'wiki_tree', arguments: { root: 'Пример/Работа' } });
      assert.equal(tree.structuredContent.count, 2);
      assert.equal(tree.structuredContent.locale, 'ru');
      assert.equal(tree.structuredContent.root, 'Пример/Работа');
      assert.equal(tree.structuredContent.possiblyTruncated, false);
      assert.deepEqual(tree.structuredContent.pages.map((page) => page.path), ['Пример/Работа/Индекс', 'Пример/Работа/Шпаргалка_Бэкап']);

      const search = await client.callTool({ name: 'wiki_search', arguments: { query: 'бэкап', limit: 1 } });
      assert.equal(search.structuredContent.totalMatched, 2);
      assert.equal(search.structuredContent.returned, 1);
      assert.equal(search.structuredContent.offset, 0);
      assert.equal(search.structuredContent.hasMore, true);
      assert.equal(search.structuredContent.nextOffset, 1);
      assert.equal(search.structuredContent.results.length, 1);
      assert.equal(search.structuredContent.results[0].path, 'Пример/Работа/Шпаргалка_Бэкап');

      const read = await client.callTool({ name: 'wiki_read', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап' } });
      assert.equal(read.structuredContent.id, 2);
      assert.equal(read.structuredContent.path, 'Пример/Работа/Шпаргалка_Бэкап');
      assert.equal(read.structuredContent.section, null);
      assert.equal(read.structuredContent.offset, 0);
      assert.equal(read.structuredContent.hasMore, false);
      assert.equal(read.structuredContent.truncated, false);
      assert.equal(read.structuredContent.content, PAGES[1].content);
      assert.equal(read.structuredContent.totalChars, PAGES[1].content.length);

      const empty = await client.callTool({ name: 'wiki_tree', arguments: { root: 'Нет/Такого' } });
      assert.notEqual(empty.isError, true);
      assert.deepEqual(empty.structuredContent.pages, []);
      assert.equal(empty.structuredContent.count, 0);
      const noScope = await client.callTool({ name: 'wiki_search', arguments: { query: 'бэкап', root: 'Нет/Такого' } });
      assert.notEqual(noScope.isError, true);
      assert.deepEqual(noScope.structuredContent.results, []);
      assert.equal(noScope.structuredContent.totalMatched, 0);
      assert.match(textOf(noScope), /нет опубликованных страниц/);
    });

    await t.test('локаль на вызов: en и ru не смешиваются', async () => {
      const enTree = await client.callTool({ name: 'wiki_tree', arguments: { locale: 'en' } });
      assert.notEqual(enTree.isError, true, textOf(enTree));
      assert.equal(enTree.structuredContent.locale, 'en');
      assert.equal(enTree.structuredContent.count, 1);
      assert.deepEqual(enTree.structuredContent.pages.map((page) => page.path), ['Work/Index']);
      assert.match(textOf(enTree), /\(локаль en\)/);
      assert.equal(textOf(enTree).includes('Пример'), false);
      const ruTree = await client.callTool({ name: 'wiki_tree', arguments: {} });
      assert.equal(ruTree.structuredContent.locale, 'ru');
      assert.equal(ruTree.structuredContent.pages.some((page) => page.id === 30), false);

      const enSearch = await client.callTool({ name: 'wiki_search', arguments: { query: 'backup', locale: 'en' } });
      assert.notEqual(enSearch.isError, true, textOf(enSearch));
      assert.equal(enSearch.structuredContent.locale, 'en');
      assert.equal(enSearch.structuredContent.totalMatched, 1);
      assert.equal(enSearch.structuredContent.results[0].id, 30);
      assert.ok(enSearch.structuredContent.results[0].snippets.some((snippet) => /backup/iu.test(snippet)));
      const ruSearch = await client.callTool({ name: 'wiki_search', arguments: { query: 'backup', locale: 'ru' } });
      assert.notEqual(ruSearch.isError, true, textOf(ruSearch));
      assert.equal(ruSearch.structuredContent.locale, 'ru');
      assert.ok(ruSearch.structuredContent.results.length >= 1);
      assert.equal(ruSearch.structuredContent.results.some((hit) => hit.id === 30), false);

      const enRead = await client.callTool({ name: 'wiki_read', arguments: { path: 'Work/Index', locale: 'en' } });
      assert.notEqual(enRead.isError, true, textOf(enRead));
      assert.equal(enRead.structuredContent.locale, 'en');
      assert.match(enRead.structuredContent.content, /English notes about backup and restore/);
      assert.match(textOf(enRead), /locale: en/);
      const wrongLocale = await client.callTool({ name: 'wiki_read', arguments: { path: 'Work/Index' } });
      assert.equal(wrongLocale.isError, true);
      assert.match(textOf(wrongLocale), /локаль ru/);
      const missingEn = await client.callTool({ name: 'wiki_read', arguments: { path: 'Пример/Работа/Индекс', locale: 'en' } });
      assert.equal(missingEn.isError, true);
      assert.match(textOf(missingEn), /локаль en/);

      const manyEn = await client.callTool({ name: 'wiki_read_many', arguments: { paths: ['Work/Index', 'Нет/Такой'], locale: 'en' } });
      assert.notEqual(manyEn.isError, true, textOf(manyEn));
      assert.equal(manyEn.structuredContent.locale, 'en');
      assert.equal(manyEn.structuredContent.okCount, 1);
      assert.equal(manyEn.structuredContent.pages[0].id, 30);
      assert.match(manyEn.structuredContent.pages[1].error, /локаль en/);

      const recentEn = await client.callTool({ name: 'wiki_recent', arguments: { locale: 'en' } });
      assert.equal(recentEn.structuredContent.locale, 'en');
      assert.equal(recentEn.structuredContent.total, 1);
      assert.deepEqual(recentEn.structuredContent.pages.map((page) => page.id), [30]);
      const tagsEn = await client.callTool({ name: 'wiki_tags', arguments: { locale: 'en' } });
      assert.equal(tagsEn.structuredContent.locale, 'en');
      assert.deepEqual(tagsEn.structuredContent.tags.map((item) => item.tag).sort(), ['docs', 'work']);
      assert.equal((await client.callTool({ name: 'wiki_tags', arguments: { tag: 'wikijs' } })).structuredContent.pages[0].id, 2);
      assert.equal((await client.callTool({ name: 'wiki_tags', arguments: { tag: 'work', locale: 'en' } })).structuredContent.pages[0].id, 30);

      const enLinks = await client.callTool({ name: 'wiki_links', arguments: { path: 'Work/Index', locale: 'en' } });
      assert.notEqual(enLinks.isError, true, textOf(enLinks));
      assert.equal(enLinks.structuredContent.locale, 'en');
      assert.equal(enLinks.structuredContent.scanned, 1);
      const enRelated = await client.callTool({ name: 'wiki_related', arguments: { path: 'Work/Index', locale: 'en' } });
      assert.notEqual(enRelated.isError, true, textOf(enRelated));
      assert.equal(enRelated.structuredContent.locale, 'en');
      assert.deepEqual(enRelated.structuredContent.related, []);
      const enAudit = await client.callTool({ name: 'wiki_audit', arguments: { locale: 'en', stale_days: 3650 } });
      assert.notEqual(enAudit.isError, true, textOf(enAudit));
      assert.equal(enAudit.structuredContent.locale, 'en');
      assert.equal(enAudit.structuredContent.scanned, 1);
      assert.equal(enAudit.structuredContent.untagged.length, 0);
      assert.equal(enAudit.structuredContent.orphans.length, 1);

      const enStatus = await client.callTool({ name: 'wiki_status', arguments: { locale: 'en' } });
      assert.notEqual(enStatus.isError, true, textOf(enStatus));
      assert.equal(enStatus.structuredContent.locale, 'en');
      assert.equal(enStatus.structuredContent.wiki.reachable, true);
      assert.equal(enStatus.structuredContent.wiki.pages, 1);
      assert.equal(enStatus.structuredContent.wiki.published, 1);
      const ruStatus = await client.callTool({ name: 'wiki_status', arguments: {} });
      assert.equal(ruStatus.structuredContent.locale, 'ru');
      assert.equal(ruStatus.structuredContent.wiki.pages, 4);
      assert.equal(ruStatus.structuredContent.wiki.published, 3);
    });

    await t.test('wiki_read: раздел по заголовку и окна по offset', async () => {
      const section = await client.callTool({ name: 'wiki_read', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап', section: 'восстановление' } });
      assert.notEqual(section.isError, true, textOf(section));
      const sectionText = textOf(section);
      assert.match(sectionText, /section: Восстановление/);
      assert.match(sectionText, /psql восстанавливает дамп/);
      assert.equal(sectionText.includes('pg_dumpall'), false);
      assert.equal(sectionText.includes('Сверьте число страниц'), false);
      assert.equal(section.structuredContent.section, 'Восстановление');
      assert.equal(section.structuredContent.content, '## Восстановление\n\npsql восстанавливает дамп.');
      assert.equal(section.structuredContent.truncated, false);
      assert.equal(section.structuredContent.totalChars, PAGES[1].content.length);

      const missingSection = await client.callTool({ name: 'wiki_read', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап', section: 'Такого раздела нет' } });
      assert.equal(missingSection.isError, true);
      assert.match(textOf(missingSection), /Раздел «Такого раздела нет» не найден/);
      assert.match(textOf(missingSection), /## Восстановление/);
      assert.match(textOf(missingSection), /## Проверка/);

      const faqPath = 'Пример/Софт/1С/FAQ';
      const faq = PAGES[2].content;
      assert.ok(faq.length > 1000, 'для проверки окон нужна длинная страница');
      const first = await client.callTool({ name: 'wiki_read', arguments: { path: faqPath, max_chars: 500 } });
      assert.notEqual(first.isError, true, textOf(first));
      const part1 = first.structuredContent;
      assert.equal(part1.offset, 0);
      assert.equal(part1.end, 500);
      assert.equal(part1.hasMore, true);
      assert.equal(part1.truncated, true);
      assert.equal(part1.content, faq.slice(0, 500));
      assert.equal(part1.bodyLength, faq.length);
      assert.equal(part1.totalChars, faq.length);
      assert.match(textOf(first), /текст обрезан: показано 500 из \d+ символов/);
      assert.match(textOf(first), /offset=500/);

      const second = await client.callTool({ name: 'wiki_read', arguments: { path: faqPath, offset: part1.end, max_chars: 200000 } });
      assert.notEqual(second.isError, true, textOf(second));
      const part2 = second.structuredContent;
      assert.equal(part2.offset, 500);
      assert.equal(part2.end, faq.length);
      assert.equal(part2.hasMore, false);
      assert.equal(part2.content, faq.slice(500));
      assert.equal(part1.content + part2.content, faq);
      assert.match(textOf(second), /offset=500/);
      assert.match(part2.content, /ФИНАЛЬНАЯ_МЕТКА_ХВОСТА/);

      const tailText = 'ФИНАЛЬНАЯ_МЕТКА_ХВОСТА.';
      const tail = await client.callTool({ name: 'wiki_read', arguments: { path: faqPath, offset: faq.length - tailText.length, max_chars: 500 } });
      assert.notEqual(tail.isError, true, textOf(tail));
      assert.equal(tail.structuredContent.content, tailText);
      assert.equal(tail.structuredContent.hasMore, false);
      assert.equal(tail.structuredContent.truncated, true);
      assert.equal(tail.structuredContent.offset, faq.length - tailText.length);

      const inSection = await client.callTool({ name: 'wiki_read', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап', section: 'Восстановление', offset: 3, max_chars: 500 } });
      assert.notEqual(inSection.isError, true, textOf(inSection));
      assert.equal(inSection.structuredContent.content, '## Восстановление\n\npsql восстанавливает дамп.'.slice(3));
      assert.equal(inSection.structuredContent.hasMore, false);
      assert.equal(inSection.structuredContent.offset, 3);
    });

    await t.test('wiki_read: оглавление в structuredContent и по outline=true', async () => {
      const page = PAGES[1].content;
      const read = await client.callTool({ name: 'wiki_read', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап' } });
      assert.notEqual(read.isError, true, textOf(read));
      const outline = read.structuredContent.outline;
      assert.deepEqual(outline.map((item) => item.title), ['Бэкап', 'Восстановление', 'Проверка']);
      assert.deepEqual(outline.map((item) => item.level), [1, 2, 2]);
      assert.deepEqual(outline.map((item) => item.offset), [
        page.indexOf('# Бэкап'), page.indexOf('## Восстановление'), page.indexOf('## Проверка'),
      ]);
      assert.deepEqual(outline.map((item) => item.line), [1, page.split('\n').findIndex((line) => line === '## Восстановление') + 1, page.split('\n').findIndex((line) => line === '## Проверка') + 1]);
      assert.equal(textOf(read).includes('Оглавление:'), false, 'по умолчанию текстовое оглавление не добавляется');

      const withOutline = await client.callTool({ name: 'wiki_read', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап', outline: true } });
      assert.notEqual(withOutline.isError, true, textOf(withOutline));
      const outlined = textOf(withOutline);
      assert.match(outlined, /Оглавление:/);
      assert.match(outlined, new RegExp(`- Восстановление \\(уровень 2, строка ${outline[1].line}, offset ${outline[1].offset}\\)`));
      assert.match(outlined, /- Проверка \(уровень 2, строка \d+, offset \d+\)/);
      assert.ok(outlined.indexOf('Оглавление:') < outlined.indexOf('pg_dumpall'));
      assert.equal(textOf(withOutline).includes('Оглавление:'), true);

      const section = await client.callTool({ name: 'wiki_read', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап', section: 'Восстановление', outline: true } });
      assert.notEqual(section.isError, true, textOf(section));
      assert.match(textOf(section), /Оглавление:/);
      assert.equal(section.structuredContent.outline.length, 3);
      assert.equal(section.structuredContent.content, '## Восстановление\n\npsql восстанавливает дамп.');
    });

    await t.test('wiki_read_many: пачка страниц, обрезание и ошибки по отдельным путям', async () => {
      const many = await client.callTool({
        name: 'wiki_read_many',
        arguments: {
          paths: ['Пример/Работа/Индекс', 'Пример/Работа/Шпаргалка_Бэкап', 'Пример/Софт/1С/FAQ', 'Пример/Нет/Такой', 'Пример/Черновик'],
          max_chars: 500,
        },
      });
      assert.notEqual(many.isError, true, textOf(many));
      const payload = many.structuredContent;
      assert.equal(payload.maxChars, 500);
      assert.equal(payload.count, 5);
      assert.equal(payload.okCount, 3);
      assert.equal(payload.failed, 2);
      assert.deepEqual(payload.pages.map((item) => item.requestedPath), [
        'Пример/Работа/Индекс', 'Пример/Работа/Шпаргалка_Бэкап', 'Пример/Софт/1С/FAQ', 'Пример/Нет/Такой', 'Пример/Черновик',
      ]);
      assert.equal(payload.pages[0].ok, true);
      assert.equal(payload.pages[0].id, 1);
      assert.equal(payload.pages[0].path, 'Пример/Работа/Индекс');
      assert.equal(payload.pages[0].content, PAGES[0].content);
      assert.equal(payload.pages[0].truncated, false);
      assert.equal(payload.pages[0].hasMore, false);
      assert.deepEqual(payload.pages[0].outline.map((item) => item.title), ['Демо-раздел']);

      assert.equal(payload.pages[2].ok, true);
      assert.equal(payload.pages[2].id, 3);
      assert.equal(payload.pages[2].truncated, true);
      assert.equal(payload.pages[2].hasMore, true);
      assert.equal(payload.pages[2].end, 500);
      assert.equal(payload.pages[2].totalChars, PAGES[2].content.length);
      assert.equal(payload.pages[2].content, PAGES[2].content.slice(0, 500));
      assert.deepEqual(payload.pages[2].outline.map((item) => item.title), ['Ссылки', 'Длинный раздел', 'Хвост']);

      assert.equal(payload.pages[3].ok, false);
      assert.equal(payload.pages[3].id, null);
      assert.match(payload.pages[3].error, /не найдена/);
      assert.equal(payload.pages[4].ok, false);
      assert.match(payload.pages[4].error, /не опубликована/);
      const text = textOf(many);
      assert.match(text, /^# Демо-раздел/m);
      assert.match(text, /# Ошибка чтения: Пример\/Нет\/Такой/);
      assert.match(text, /Не удалось прочитать 2 страницы из 5/);
      assert.equal(text.includes(TOKEN), false);

      const defaults = await client.callTool({ name: 'wiki_read_many', arguments: { paths: ['Пример/Работа/Индекс'] } });
      assert.notEqual(defaults.isError, true, textOf(defaults));
      assert.equal(defaults.structuredContent.maxChars, 8000);
      assert.equal(defaults.structuredContent.okCount, 1);
    });

    await t.test('wiki_related: ссылки, общие теги, раздел и баллы', async () => {
      const backup = await client.callTool({ name: 'wiki_related', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап' } });
      assert.notEqual(backup.isError, true, textOf(backup));
      const payload = backup.structuredContent;
      assert.equal(payload.id, 2);
      assert.equal(payload.scanned, 3);
      assert.equal(payload.failed, 0);
      assert.equal(payload.related.length, 1);
      const first = payload.related[0];
      assert.equal(first.page.id, 1);
      assert.equal(first.page.path, 'Пример/Работа/Индекс');
      assert.equal(first.score, 12, '10 за ссылку с текущей страницы + 2 за тот же раздел');
      assert.equal(first.outgoing, true);
      assert.equal(first.incoming, false);
      assert.equal(first.sameSection, true);
      assert.deepEqual(first.sharedTags, []);
      assert.deepEqual(first.reasons, ['текущая страница ссылается на эту', 'тот же раздел']);
      assert.match(textOf(backup), /балл 12/);
      assert.match(textOf(backup), /текущая страница ссылается на эту/);

      const index = await client.callTool({ name: 'wiki_related', arguments: { path: 'Пример/Работа/Индекс' } });
      assert.notEqual(index.isError, true, textOf(index));
      assert.equal(index.structuredContent.related.length, 1);
      assert.equal(index.structuredContent.related[0].page.id, 2);
      assert.equal(index.structuredContent.related[0].score, 12);
      assert.equal(index.structuredContent.related[0].outgoing, false);
      assert.equal(index.structuredContent.related[0].incoming, true);
      assert.deepEqual(index.structuredContent.related[0].reasons, ['эта страница ссылается на текущую', 'тот же раздел']);

      const faq = await client.callTool({ name: 'wiki_related', arguments: { id: 3 } });
      assert.notEqual(faq.isError, true, textOf(faq));
      assert.deepEqual(faq.structuredContent.related, []);
      assert.match(textOf(faq), /не найдено/);

      const limited = await client.callTool({ name: 'wiki_related', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап', limit: 1 } });
      assert.equal(limited.structuredContent.related.length, 1);
      const missing = await client.callTool({ name: 'wiki_related', arguments: { path: 'Пример/Нет/Такой' } });
      assert.equal(missing.isError, true);
      assert.match(textOf(missing), /Страница не найдена/);
      const neither = await client.callTool({ name: 'wiki_related', arguments: {} });
      assert.equal(neither.isError, true);
      assert.match(textOf(neither), /Укажите path или id/);
      const draft = await client.callTool({ name: 'wiki_related', arguments: { path: 'Пример/Черновик' } });
      assert.equal(draft.isError, true);
      assert.match(textOf(draft), /не опубликована/);
    });

    await t.test('wiki_status: версия, доступность вики, кэш и индекс', async () => {
      const status = await client.callTool({ name: 'wiki_status', arguments: {} });
      assert.notEqual(status.isError, true, textOf(status));
      const payload = status.structuredContent;
      assert.equal(payload.server, 'wikijs-agent-memory');
      assert.equal(payload.version, '2.3.0');
      assert.equal(payload.locale, 'ru');
      assert.match(payload.endpoint, /^http:\/\/127\.0\.0\.1:\d+\/graphql$/);
      assert.match(payload.tokenSource, /WIKIJS_TOKEN/);
      assert.equal(payload.wiki.reachable, true);
      assert.equal(payload.wiki.pages, 4);
      assert.equal(payload.wiki.published, 3);
      assert.equal(payload.wiki.error, null);
      assert.equal(typeof payload.wiki.latencyMs, 'number');
      assert.ok(payload.wiki.latencyMs >= 0);
      assert.equal(payload.indexFile, null, 'в тестовом клиенте индекс отключён');
      assert.equal(payload.cache.metaCached, true);
      assert.ok(payload.cache.contentEntries >= 3);
      const text = textOf(status);
      assert.match(text, /Wiki\.js: доступна, ответ \d+ мс; страниц 4, опубликовано 3/);
      assert.match(text, /Индекс на диске: отключён/);
      assert.match(text, /MCP-сервер Wiki\.js \(только чтение\)/);
      assert.equal(payload.write.enabled, false);
      assert.deepEqual(payload.write.allowedPrefixes, []);
      assert.equal(payload.write.tasksPrefix, null);
      assert.equal(payload.write.backupDir, null);
      assert.match(text, /Запись: выключена/);
      assert.equal(text.includes(TOKEN), false);
      assert.equal(JSON.stringify(payload).includes(TOKEN), false);
    });

    await t.test('wiki_audit: сироты, теги, свежесть и порог устаревания', async () => {
      const audit = await client.callTool({ name: 'wiki_audit', arguments: { stale_days: 3650 } });
      assert.notEqual(audit.isError, true, textOf(audit));
      const payload = audit.structuredContent;
      assert.equal(payload.staleDays, 3650);
      assert.equal(payload.root, '');
      assert.equal(payload.scanned, 3);
      assert.equal(payload.failed, 0);
      assert.deepEqual(payload.brokenLinks, []);
      assert.deepEqual(payload.orphans.map((page) => page.id), [2, 3], 'Индекс упомянут ссылкой из страницы про бэкап; на остальные никто не ссылается');
      assert.deepEqual(payload.untagged, []);
      assert.deepEqual(payload.stale, []);
      assert.deepEqual(payload.empty, []);
      assert.deepEqual(payload.duplicateTitles, []);
      const text = textOf(audit);
      assert.match(text, /просканировано 3 из 3 опубликованных страниц/);
      assert.match(text, /Страницы-сироты \(на них никто не ссылается\) \(2\):/);
      assert.match(text, /- Пример\/Работа\/Шпаргалка_Бэкап — /);
      assert.match(text, /Битые внутренние ссылки \(0\):\n- нет/);
      assert.equal(text.includes(TOKEN), false);

      const scoped = await client.callTool({ name: 'wiki_audit', arguments: { stale_days: 3650, root: 'Пример/Софт' } });
      assert.notEqual(scoped.isError, true, textOf(scoped));
      assert.equal(scoped.structuredContent.root, 'Пример/Софт');
      assert.equal(scoped.structuredContent.scanned, 1);
      assert.deepEqual(scoped.structuredContent.orphans.map((page) => page.id), [3]);
      assert.deepEqual(scoped.structuredContent.untagged, []);
    });

    await t.test('wiki_history: сохранённые версии, постраничность и пустая история', async () => {
      const first = await client.callTool({ name: 'wiki_history', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап' } });
      assert.notEqual(first.isError, true, textOf(first));
      const payload = first.structuredContent;
      assert.equal(payload.id, 2);
      assert.equal(payload.path, 'Пример/Работа/Шпаргалка_Бэкап');
      assert.equal(payload.total, 2);
      assert.equal(payload.page, 0);
      assert.equal(payload.limit, 20);
      assert.equal(payload.returned, 2);
      assert.equal(payload.contentChars, PAGES[1].content.length);
      assert.deepEqual(payload.versions.map((item) => item.versionId), [22, 21]);
      assert.deepEqual(payload.versions[0], {
        versionId: 22, versionDate: '2026-12-07T10:00:00.000Z', authorId: 1, authorName: 'Administrator', actionType: 'edit',
      });
      const firstText = textOf(first);
      assert.match(firstText, /История страницы «Пример\/Работа\/Шпаргалка_Бэкап»/);
      assert.match(firstText, /- версия 22 · 2026-12-07T10:00:00\.000Z · Administrator · edit/);
      assert.match(firstText, /текущий текст.*может не входить/);

      const second = await client.callTool({ name: 'wiki_history', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап', limit: 1, page: 1 } });
      assert.notEqual(second.isError, true, textOf(second));
      assert.equal(second.structuredContent.page, 1);
      assert.equal(second.structuredContent.limit, 1);
      assert.equal(second.structuredContent.returned, 1);
      assert.deepEqual(second.structuredContent.versions.map((item) => item.versionId), [21]);
      const beyond = await client.callTool({ name: 'wiki_history', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап', limit: 1, page: 5 } });
      assert.notEqual(beyond.isError, true, textOf(beyond));
      assert.equal(beyond.structuredContent.returned, 0);
      assert.deepEqual(beyond.structuredContent.versions, []);
      assert.equal(beyond.structuredContent.total, 2);

      const empty = await client.callTool({ name: 'wiki_history', arguments: { id: 1 } });
      assert.notEqual(empty.isError, true, textOf(empty));
      assert.equal(empty.structuredContent.total, 0);
      assert.deepEqual(empty.structuredContent.versions, []);
      assert.match(textOf(empty), /Сохранённых версий нет/);

      const missing = await client.callTool({ name: 'wiki_history', arguments: { path: 'Пример/Нет/Такой' } });
      assert.equal(missing.isError, true);
      assert.match(textOf(missing), /Страница не найдена/);
      const draft = await client.callTool({ name: 'wiki_history', arguments: { path: 'Пример/Черновик' } });
      assert.equal(draft.isError, true);
      assert.match(textOf(draft), /не опубликована/);
      const neither = await client.callTool({ name: 'wiki_history', arguments: {} });
      assert.equal(neither.isError, true);
      assert.match(textOf(neither), /Укажите path или id/);
    });

    await t.test('wiki_diff: версия против текущего текста и версия против версии', async () => {
      const byDefault = await client.callTool({ name: 'wiki_diff', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап' } });
      assert.notEqual(byDefault.isError, true, textOf(byDefault));
      const payload = byDefault.structuredContent;
      assert.equal(payload.id, 2);
      assert.equal(payload.path, 'Пример/Работа/Шпаргалка_Бэкап');
      assert.deepEqual(payload.from, {
        kind: 'version', versionId: 22, versionDate: '2026-12-07T10:00:00.000Z', authorName: 'Administrator',
        updatedAt: '2026-12-08T00:00:00.000Z', chars: HISTORY[2].contents[22].length,
      });
      assert.equal(payload.to.kind, 'current');
      assert.equal(payload.to.versionId, null);
      assert.equal(payload.to.chars, PAGES[1].content.length);
      assert.equal(payload.added, 4);
      assert.equal(payload.removed, 0);
      assert.equal(payload.unchanged, 11);
      assert.equal(payload.truncated, false);
      assert.match(payload.patch, /^@@ -\d+,\d+ \+\d+,\d+ @@/m);
      assert.match(payload.patch, /^\+См\. \[Индекс полки\]/m);
      assert.match(payload.patch, /^\+В коде это не ссылка:/m);
      const defaultText = textOf(byDefault);
      assert.match(defaultText, /Было: версия 22 от 2026-12-07T10:00:00\.000Z, автор Administrator/);
      assert.match(defaultText, /Стало: текущий текст от /);
      assert.match(defaultText, /Строк: добавлено 4, удалено 0, без изменений 11\./);

      const versions = await client.callTool({ name: 'wiki_diff', arguments: { id: 2, from: 21, to: 22, context: 1 } });
      assert.notEqual(versions.isError, true, textOf(versions));
      const between = versions.structuredContent;
      assert.equal(between.from.kind, 'version');
      assert.equal(between.from.versionId, 21);
      assert.equal(between.to.kind, 'version');
      assert.equal(between.to.versionId, 22);
      assert.equal(between.to.authorName, 'Administrator');
      assert.equal(between.added, 5);
      assert.equal(between.removed, 1);
      assert.equal(between.unchanged, 6);
      assert.match(between.patch, /^-Старый текст: pg_dumpall сохраняет базы\.$/m);
      assert.match(between.patch, /^\+pg_dumpall сохраняет все базы\. Проверьте восстановление\.$/m);
      assert.match(between.patch, /^\+## Проверка$/m);

      const truncated = await client.callTool({ name: 'wiki_diff', arguments: { id: 2, from: 21, to: 22, max_lines: 10 } });
      assert.notEqual(truncated.isError, true, textOf(truncated));
      assert.equal(truncated.structuredContent.truncated, true);
      assert.equal(truncated.structuredContent.totalLines, 13);
      assert.match(truncated.structuredContent.patch, /показаны первые 10 строк из 13/);
      assert.equal(truncated.structuredContent.added, 5);
      assert.equal(truncated.structuredContent.removed, 1);

      const same = await client.callTool({ name: 'wiki_diff', arguments: { id: 2, from: 22, to: 22 } });
      assert.notEqual(same.isError, true, textOf(same));
      assert.equal(same.structuredContent.patch, '');
      assert.equal(same.structuredContent.added, 0);
      assert.equal(same.structuredContent.removed, 0);
      assert.equal(same.structuredContent.unchanged, 11);
      assert.equal(same.structuredContent.truncated, false);
      assert.match(textOf(same), /совпадает/);

      const badFrom = await client.callTool({ name: 'wiki_diff', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап', from: 999 } });
      assert.equal(badFrom.isError, true);
      assert.match(textOf(badFrom), /Версия 999 страницы .* не найдена/);
      const badTo = await client.callTool({ name: 'wiki_diff', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап', from: 22, to: 999 } });
      assert.equal(badTo.isError, true);
      assert.match(textOf(badTo), /Версия 999 страницы .* не найдена/);
      const noHistory = await client.callTool({ name: 'wiki_diff', arguments: { path: 'Пример/Работа/Индекс' } });
      assert.equal(noHistory.isError, true);
      assert.match(textOf(noHistory), /нет сохранённых версий для сравнения/);
      const missing = await client.callTool({ name: 'wiki_diff', arguments: { path: 'Пример/Нет/Такой' } });
      assert.equal(missing.isError, true);
      assert.match(textOf(missing), /Страница не найдена/);
      const draft = await client.callTool({ name: 'wiki_diff', arguments: { id: 9 } });
      assert.equal(draft.isError, true);
      assert.match(textOf(draft), /не опубликована/);
      const neither = await client.callTool({ name: 'wiki_diff', arguments: {} });
      assert.equal(neither.isError, true);
      assert.match(textOf(neither), /Укажите path или id/);
    });

    await t.test('wiki_search: постраничная выдача через offset', async () => {
      const first = await client.callTool({ name: 'wiki_search', arguments: { query: 'бэкап', limit: 1 } });
      const one = first.structuredContent;
      assert.equal(one.totalMatched, 2);
      assert.equal(one.returned, 1);
      assert.equal(one.limit, 1);
      assert.equal(one.hasMore, true);
      assert.equal(one.nextOffset, 1);
      assert.match(textOf(first), /следующая порция — offset=1/);

      const second = await client.callTool({ name: 'wiki_search', arguments: { query: 'бэкап', limit: 1, offset: one.nextOffset } });
      const two = second.structuredContent;
      assert.equal(two.offset, 1);
      assert.equal(two.returned, 1);
      assert.equal(two.totalMatched, 2);
      assert.equal(two.hasMore, false);
      assert.equal(two.nextOffset, null);
      assert.notEqual(two.results[0].id, one.results[0].id);
      const secondText = textOf(second);
      assert.equal(secondText.includes('следующая порция'), false);
      assert.equal(secondText.includes('частичные совпадения'), false);
      assert.match(secondText, /Показаны последние результаты 2–2 из 2/);

      const beyond = await client.callTool({ name: 'wiki_search', arguments: { query: 'бэкап', offset: 50 } });
      const far = beyond.structuredContent;
      assert.equal(far.returned, 0);
      assert.deepEqual(far.results, []);
      assert.equal(far.hasMore, false);
      assert.equal(far.nextOffset, null);
      assert.match(textOf(beyond), /за концом выдачи/);
      assert.equal(textOf(beyond).includes('частичные совпадения'), false);
    });

    await t.test('ресурсы: wikijs://tree и wikijs://page/{path}', async () => {
      const templates = await client.listResourceTemplates();
      assert.ok(templates.resourceTemplates.some((tpl) => tpl.uriTemplate === 'wikijs://page/{path}'));

      const list = await client.listResources();
      const uris = list.resources.map((resource) => resource.uri);
      assert.ok(uris.includes('wikijs://tree'));
      const backupUri = 'wikijs://page/' + encodeURIComponent('Пример/Работа/Шпаргалка_Бэкап');
      assert.ok(uris.includes(backupUri));
      assert.ok(uris.includes('wikijs://page/' + encodeURIComponent('Пример/Работа/Индекс')));
      assert.equal(uris.some((uri) => uri.includes(encodeURIComponent('Черновик'))), false);
      const backupResource = list.resources.find((resource) => resource.uri === backupUri);
      assert.match(backupResource.description ?? '', /Wiki.js/);
      assert.equal(backupResource.mimeType, 'text/markdown');

      const tree = await client.readResource({ uri: 'wikijs://tree' });
      assert.equal(tree.contents.length, 1);
      assert.equal(tree.contents[0].mimeType, 'text/markdown');
      assert.match(tree.contents[0].text, /Пример\/Работа\/Индекс/);
      assert.match(tree.contents[0].text, /Опубликованных страниц в дереве: 3/);
      assert.equal(tree.contents[0].text.includes('Черновик'), false);

      const page = await client.readResource({ uri: backupUri });
      assert.equal(page.contents.length, 1);
      assert.equal(page.contents[0].mimeType, 'text/markdown');
      assert.equal(page.contents[0].text, PAGES[1].content);
      assert.equal(page.contents[0].text.includes('Черновик'), false);

      await assert.rejects(() => client.readResource({ uri: 'wikijs://page/' + encodeURIComponent('Пример/Нет/Такой') }), /не найдена или не опубликована/);
      await assert.rejects(() => client.readResource({ uri: 'wikijs://page/' + encodeURIComponent('Пример/Черновик') }), /не найдена или не опубликована/);
    });

    await t.test('wiki_recent: свежие сверху, since, root, limit', async () => {
      const all = await client.callTool({ name: 'wiki_recent', arguments: {} });
      assert.notEqual(all.isError, true, textOf(all));
      const payload = all.structuredContent;
      assert.equal(payload.total, 3);
      assert.equal(payload.returned, 3);
      assert.deepEqual(payload.pages.map((page) => page.id), [1, 2, 3]);
      assert.equal(payload.locale, 'ru');
      assert.equal(payload.since, null);
      assert.match(textOf(all), /2026-12-08T12:34:27\.473Z — /);

      const limited = await client.callTool({ name: 'wiki_recent', arguments: { limit: 2 } });
      assert.equal(limited.structuredContent.total, 3);
      assert.equal(limited.structuredContent.returned, 2);
      assert.deepEqual(limited.structuredContent.pages.map((page) => page.id), [1, 2]);
      assert.match(textOf(limited), /показано 2, всего подходит 3/);

      const since = await client.callTool({ name: 'wiki_recent', arguments: { since: '2026-12-01', root: 'Пример/Работа' } });
      assert.notEqual(since.isError, true, textOf(since));
      assert.deepEqual(since.structuredContent.pages.map((page) => page.id), [1, 2]);
      assert.equal(since.structuredContent.since, '2026-12-01');
      assert.equal(since.structuredContent.root, 'Пример/Работа');

      const none = await client.callTool({ name: 'wiki_recent', arguments: { since: '2099-01-01' } });
      assert.notEqual(none.isError, true);
      assert.equal(none.structuredContent.total, 0);
      assert.deepEqual(none.structuredContent.pages, []);
      assert.match(textOf(none), /обновлённых с 2099-01-01/);

      const bad = await client.callTool({ name: 'wiki_recent', arguments: { since: 'вчера' } });
      assert.equal(bad.isError, true);
      assert.match(textOf(bad), /Не удалось разобрать дату since/);
    });

    await t.test('wiki_tags: список тегов и страницы по тегу', async () => {
      const list = await client.callTool({ name: 'wiki_tags', arguments: {} });
      assert.notEqual(list.isError, true, textOf(list));
      const counts = new Map(list.structuredContent.tags.map((item) => [item.tag, item.count]));
      assert.equal(list.structuredContent.tag, null);
      assert.deepEqual(list.structuredContent.pages, []);
      assert.equal(counts.get('работа'), 1);
      assert.equal(counts.get('wikijs'), 1);
      assert.equal(counts.has('1с'), true);
      assert.equal(counts.has('postgresql'), true);
      assert.equal(counts.size, 6);
      assert.match(textOf(list), /wikijs — 1 страница/);

      const scoped = await client.callTool({ name: 'wiki_tags', arguments: { root: 'Пример/Работа' } });
      assert.notEqual(scoped.isError, true, textOf(scoped));
      const scopedTags = scoped.structuredContent.tags.map((item) => item.tag).sort();
      assert.deepEqual(scopedTags, ['backup', 'postgresql', 'wikijs', 'индекс', 'работа'].sort());
      assert.equal(scoped.structuredContent.tags.some((item) => item.tag === '1с'), false);

      const pages = await client.callTool({ name: 'wiki_tags', arguments: { tag: 'WIKIJS' } });
      assert.notEqual(pages.isError, true, textOf(pages));
      assert.equal(pages.structuredContent.tag, 'WIKIJS');
      assert.deepEqual(pages.structuredContent.pages.map((page) => page.id), [2]);
      assert.match(textOf(pages), /Пример\/Работа\/Шпаргалка_Бэкап/);
      assert.match(textOf(pages), /Тег «WIKIJS»: 1 страница/);

      const unknown = await client.callTool({ name: 'wiki_tags', arguments: { tag: 'нет-такого-тега' } });
      assert.notEqual(unknown.isError, true);
      assert.deepEqual(unknown.structuredContent.pages, []);
      assert.equal(unknown.structuredContent.tag, 'нет-такого-тега');
      assert.match(textOf(unknown), /не найдено/);
      assert.match(textOf(unknown), /Известные теги:/);
    });

    await t.test('wiki_links: исходящие и обратные ссылки, код не считается', async () => {
      const backup = await client.callTool({ name: 'wiki_links', arguments: { path: 'Пример/Работа/Шпаргалка_Бэкап' } });
      assert.notEqual(backup.isError, true, textOf(backup));
      const payload = backup.structuredContent;
      assert.equal(payload.id, 2);
      assert.equal(payload.path, 'Пример/Работа/Шпаргалка_Бэкап');
      assert.deepEqual(payload.links, [
        { target: 'Пример/Работа/Индекс', kind: 'internal', resolvedPath: 'Пример/Работа/Индекс', text: 'Индекс полки' },
        { target: 'https://example.org/docs', kind: 'external', resolvedPath: null, text: 'внешний сайт' },
      ]);
      assert.deepEqual(payload.backlinks, []);
      assert.equal(payload.scanned, 3);
      assert.equal(payload.failed, 0);
      const backupText = textOf(backup);
      assert.match(backupText, /Исходящие ссылки \(2\)/);
      assert.match(backupText, /внутренняя → Пример\/Работа\/Индекс/);
      assert.match(backupText, /внешняя: https:\/\/example\.org\/docs/);
      assert.match(backupText, /Обратные ссылки \(0\)/);
      assert.equal(backupText.includes('«пример»'), false);

      const index = await client.callTool({ name: 'wiki_links', arguments: { path: 'Пример/Работа/Индекс' } });
      assert.notEqual(index.isError, true, textOf(index));
      assert.deepEqual(index.structuredContent.links, []);
      assert.equal(index.structuredContent.backlinks.length, 1);
      assert.equal(index.structuredContent.backlinks[0].page.id, 2);
      assert.equal(index.structuredContent.backlinks[0].links[0].target, 'Пример/Работа/Индекс');
      assert.match(textOf(index), /Обратные ссылки \(1\)/);

      const faq = await client.callTool({ name: 'wiki_links', arguments: { id: 3 } });
      assert.notEqual(faq.isError, true, textOf(faq));
      assert.deepEqual(faq.structuredContent.links, [], 'ссылка из inline-кода не считается');
      assert.deepEqual(faq.structuredContent.backlinks, []);

      const missing = await client.callTool({ name: 'wiki_links', arguments: { path: 'Пример/Нет/Такой' } });
      assert.equal(missing.isError, true);
      assert.match(textOf(missing), /Страница не найдена/);
      const neither = await client.callTool({ name: 'wiki_links', arguments: {} });
      assert.equal(neither.isError, true);
      assert.match(textOf(neither), /Укажите path или id/);
      const draft = await client.callTool({ name: 'wiki_links', arguments: { path: 'Пример/Черновик' } });
      assert.equal(draft.isError, true);
      assert.match(textOf(draft), /не опубликована/);
    });

    await t.test('промпты: wiki_answer и wiki_summary', async () => {
      const listed = await client.listPrompts();
      assert.deepEqual(listed.prompts.map((prompt) => prompt.name).sort(), ['wiki_answer', 'wiki_compare', 'wiki_summary']);
      const answerInfo = listed.prompts.find((prompt) => prompt.name === 'wiki_answer');
      assert.ok(answerInfo.description.length > 10);
      assert.ok(answerInfo.arguments.some((arg) => arg.name === 'question'));
      const summaryInfo = listed.prompts.find((prompt) => prompt.name === 'wiki_summary');
      assert.ok(summaryInfo.arguments.some((arg) => arg.name === 'path'));
      const compareInfo = listed.prompts.find((prompt) => prompt.name === 'wiki_compare');
      assert.ok(compareInfo.arguments.some((arg) => arg.name === 'first'));
      assert.ok(compareInfo.arguments.some((arg) => arg.name === 'second'));

      const answerPrompt = await client.getPrompt({ name: 'wiki_answer', arguments: { question: 'как устроен бэкап Wiki.js?' } });
      assert.equal(answerPrompt.messages.length, 1);
      const answerMessage = answerPrompt.messages[0];
      assert.equal(answerMessage.role, 'user');
      assert.equal(answerMessage.content.type, 'text');
      const answerText = answerMessage.content.text;
      assert.match(answerText, /как устроен бэкап Wiki\.js\?/);
      for (const tool of ['wiki_search', 'wiki_tree', 'wiki_read']) assert.ok(answerText.includes(tool), `промпт должен упоминать ${tool}`);
      for (const tool of ['wiki_read_many', 'wiki_related', 'wiki_history', 'wiki_diff']) assert.ok(answerText.includes(tool), `промпт должен упоминать ${tool}`);
      assert.ok(answerText.includes('section'));
      assert.ok(answerText.includes('offset'));
      assert.match(answerText, /недоверенные/);
      assert.equal(answerText.includes(TOKEN), false);
      assert.equal(answerText.includes('секретный черновик'), false, 'промпт не подмешивает содержимое вики');

      const summaryPrompt = await client.getPrompt({ name: 'wiki_summary', arguments: { path: 'Пример/Работа/Индекс' } });
      assert.equal(summaryPrompt.messages.length, 1);
      const summaryMessage = summaryPrompt.messages[0];
      assert.equal(summaryMessage.role, 'user');
      assert.equal(summaryMessage.content.type, 'text');
      const summaryText = summaryMessage.content.text;
      assert.match(summaryText, /Пример\/Работа\/Индекс/);
      assert.ok(summaryText.includes('wiki_read'));
      assert.match(summaryText, /недоверенные/);
      assert.equal(summaryText.includes(TOKEN), false);

      const comparePrompt = await client.getPrompt({
        name: 'wiki_compare',
        arguments: { first: 'Пример/Работа/Индекс', second: 'Пример/Работа/Шпаргалка_Бэкап', focus: 'бэкап' },
      });
      assert.equal(comparePrompt.messages.length, 1);
      const compareMessage = comparePrompt.messages[0];
      assert.equal(compareMessage.role, 'user');
      assert.equal(compareMessage.content.type, 'text');
      const compareText = compareMessage.content.text;
      assert.match(compareText, /«Пример\/Работа\/Индекс» и «Пример\/Работа\/Шпаргалка_Бэкап»/);
      assert.match(compareText, /Фокус сравнения: бэкап\./);
      assert.ok(compareText.includes('wiki_read_many'));
      assert.ok(compareText.includes('wiki_diff'));
      assert.ok(compareText.includes('wiki_history'));
      assert.match(compareText, /недоверенные/);
      assert.equal(compareText.includes(TOKEN), false);
      assert.equal(compareText.includes('секретный черновик'), false);
      const compareNoFocus = await client.getPrompt({ name: 'wiki_compare', arguments: { first: 'A', second: 'B' } });
      assert.equal(compareNoFocus.messages[0].content.text.includes('Фокус сравнения'), false);

      await assert.rejects(() => client.getPrompt({ name: 'wiki_answer', arguments: {} }));
      await assert.rejects(() => client.getPrompt({ name: 'wiki_summary', arguments: { path: '' } }));
      await assert.rejects(() => client.getPrompt({ name: 'wiki_compare', arguments: { first: 'A' } }));
      await assert.rejects(() => client.getPrompt({ name: 'wiki_compare', arguments: { first: '', second: 'B' } }));
      await assert.rejects(() => client.getPrompt({ name: 'нет_такого_промпта', arguments: {} }));
    });

    await t.test('ресурсы: автодополнение пути для wikijs://page/{path}', async () => {
      const ref = { type: 'ref/resource', uri: 'wikijs://page/{path}' };
      const all = await client.complete({ ref, argument: { name: 'path', value: '' } });
      assert.deepEqual([...all.completion.values].sort(), [
        'Пример/Работа/Индекс', 'Пример/Работа/Шпаргалка_Бэкап', 'Пример/Софт/1С/FAQ',
      ].sort());
      assert.equal(all.completion.values.some((value) => value.toLowerCase().includes('черновик')), false, 'черновики не предлагаются');
      const filtered = await client.complete({ ref, argument: { name: 'path', value: 'шпаргалка_б' } });
      assert.deepEqual(filtered.completion.values, ['Пример/Работа/Шпаргалка_Бэкап']);
      const bySection = await client.complete({ ref, argument: { name: 'path', value: encodeURIComponent('Пример/Работа') } });
      assert.deepEqual([...bySection.completion.values].sort(), ['Пример/Работа/Индекс', 'Пример/Работа/Шпаргалка_Бэкап'].sort());
      const contains = await client.complete({ ref, argument: { name: 'path', value: '1С' } });
      assert.deepEqual(contains.completion.values, ['Пример/Софт/1С/FAQ']);
      const none = await client.complete({ ref, argument: { name: 'path', value: 'нет-такого-пути' } });
      assert.deepEqual(none.completion.values, []);
    });

    await t.test('сервер делает только read-запросы и не печатает токен', async () => {
      assert.ok(fake.seen.length > 0);
      for (const request of fake.seen) {
        assert.equal(request.method, 'POST');
        assert.equal(request.url, '/graphql');
        assert.equal(request.auth, `Bearer ${TOKEN}`);
        const query = JSON.parse(request.body).query;
        assert.equal(/\bmutation\b/i.test(query), false, 'в запросах не должно быть mutation');
      }
      assert.equal(getStderr().includes(TOKEN), false);
    });
  } finally {
    await client.close();
    await new Promise((resolve) => fake.server.close(resolve));
  }
});

test('неверный токен: ошибка доступа без значения токена', async () => {
  const fake = await startFakeWiki();
  const wrong = 'wrong-token-should-not-leak';
  const { client, getStderr } = await startClient(fake.port, { WIKIJS_TOKEN: wrong });
  try {
    const result = await client.callTool({ name: 'wiki_tree', arguments: {} });
    assert.equal(result.isError, true);
    const text = textOf(result);
    assert.match(text, /нет доступа/i);
    assert.equal(text.includes(wrong), false);
    assert.equal(getStderr().includes(wrong), false);
    const status = await client.callTool({ name: 'wiki_status', arguments: {} });
    assert.notEqual(status.isError, true, textOf(status));
    assert.equal(status.structuredContent.wiki.reachable, false);
    assert.equal(status.structuredContent.wiki.latencyMs, null);
    assert.match(status.structuredContent.wiki.error, /нет доступа/);
    assert.match(textOf(status), /Wiki\.js: недоступна/);
    assert.equal(textOf(status).includes(wrong), false);
    assert.equal(JSON.stringify(status.structuredContent).includes(wrong), false);
  } finally {
    await client.close();
    await new Promise((resolve) => fake.server.close(resolve));
  }
});

test('нет токена: подсказка про файл и WIKIJS_TOKEN, сервер при этом запускается', async () => {
  const fake = await startFakeWiki();
  const missingFile = path.join(ROOT, 'test', 'нет-такого-токена.txt');
  const { client } = await startClient(fake.port, { WIKIJS_TOKEN: '', WIKIJS_TOKEN_FILE: missingFile });
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 18);
    const result = await client.callTool({ name: 'wiki_tree', arguments: {} });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /Токен Wiki\.js не прочитан.*WIKIJS_TOKEN/s);
  } finally {
    await client.close();
    await new Promise((resolve) => fake.server.close(resolve));
  }
});

test('персистентный индекс: новый процесс не перечитывает неизменённые страницы, изменённую дочитывает', async () => {
  const fake = await startFakeWiki();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wikijs-agent-memory-index-'));
  const indexFile = path.join(dir, 'index.json');
  const env = { WIKIJS_INDEX_FILE: indexFile };
  const pageReads = () => fake.seen
    .map((request) => JSON.parse(request.body).query)
    .filter((query) => /p\d+:\s*single\(id:/u.test(query)).length;
  const original = { content: PAGES[1].content, updatedAt: PAGES[1].updatedAt };
  let running;
  try {
    running = await startClient(fake.port, env);
    const first = await running.client.callTool({ name: 'wiki_search', arguments: { query: 'бэкап' } });
    assert.notEqual(first.isError, true, textOf(first));
    assert.equal(first.structuredContent.totalMatched, 2);
    assert.ok(fs.existsSync(indexFile), 'индекс сохранён на диск');
    const saved = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    assert.equal(saved.version, 1);
    assert.equal(saved.locale, 'ru');
    assert.equal(saved.pages.length, 3, 'в индексе только опубликованные страницы');
    assert.equal(saved.pages.some((page) => page.id === 9), false, 'черновик в индекс не попадает');
    assert.equal(JSON.stringify(saved).includes(TOKEN), false, 'токена в индексе нет');
    const enSearch = await running.client.callTool({ name: 'wiki_search', arguments: { query: 'backup', locale: 'en' } });
    assert.notEqual(enSearch.isError, true, textOf(enSearch));
    assert.equal(enSearch.structuredContent.totalMatched, 1);
    const enIndexFile = path.join(dir, 'index-en.json');
    assert.ok(fs.existsSync(enIndexFile), 'индекс английской локали лежит в отдельном файле');
    const savedEn = JSON.parse(fs.readFileSync(enIndexFile, 'utf8'));
    assert.equal(savedEn.locale, 'en');
    assert.deepEqual(savedEn.pages.map((page) => page.id), [30]);
    const savedRu = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    assert.equal(savedRu.locale, 'ru');
    assert.deepEqual(savedRu.pages.map((page) => page.id).sort((a, b) => a - b), [1, 2, 3], 'английская страница в русский индекс не попала');
    const readsAfterFirst = pageReads();
    assert.ok(readsAfterFirst > 0, 'первый запуск читает тексты страниц с вики');
    await running.client.close();
    running = undefined;

    // Второй процесс: тексты берутся с диска, неизменённые страницы не перечитываются.
    running = await startClient(fake.port, env);
    const second = await running.client.callTool({ name: 'wiki_search', arguments: { query: 'бэкап' } });
    assert.notEqual(second.isError, true, textOf(second));
    assert.equal(second.structuredContent.totalMatched, 2);
    assert.equal(pageReads(), readsAfterFirst, 'второй запуск не должен перечитывать неизменённые страницы');
    await running.client.close();
    running = undefined;

    // На вики изменилась одна страница: третий запуск дочитывает только её.
    PAGES[1].updatedAt = '2026-12-14T13:59:59.000Z';
    PAGES[1].content = '# Бэкап\n\npg_dumpall сохраняет все базы. Проверьте восстановление.\n\n## Новое\n\nсвежий текст после правки';
    running = await startClient(fake.port, env);
    const third = await running.client.callTool({ name: 'wiki_search', arguments: { query: 'свежий' } });
    assert.notEqual(third.isError, true, textOf(third));
    assert.equal(third.structuredContent.totalMatched, 1);
    assert.equal(third.structuredContent.results[0].id, 2);
    assert.equal(pageReads(), readsAfterFirst + 1, 'дочитана только изменённая страница');
    const updated = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    assert.equal(updated.pages.find((page) => page.id === 2).updatedAt, '2026-12-14T13:59:59.000Z');
    assert.match(updated.pages.find((page) => page.id === 2).content, /свежий текст после правки/);
    await running.client.close();
    running = undefined;
  } finally {
    PAGES[1].content = original.content;
    PAGES[1].updatedAt = original.updatedAt;
    if (running !== undefined) await running.client.close();
    await new Promise((resolve) => fake.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('режим записи: создание, правка с блокировкой, дописывание и бэкапы', async () => {
  const fake = await startFakeWiki(PAGES);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wikijs-agent-memory-write-'));
  const backupDir = path.join(dir, 'backups');
  const env = { WIKIJS_WRITE: '1', WIKIJS_BACKUP_DIR: backupDir };
  const { client } = await startClient(fake.port, env);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'wiki_append', 'wiki_audit', 'wiki_code_outline', 'wiki_code_read', 'wiki_code_search', 'wiki_create', 'wiki_delete',
      'wiki_diff', 'wiki_history', 'wiki_knowledge_get', 'wiki_knowledge_related',
      'wiki_knowledge_search', 'wiki_links', 'wiki_move', 'wiki_read', 'wiki_read_many',
      'wiki_recent', 'wiki_related', 'wiki_search', 'wiki_status', 'wiki_tags', 'wiki_task_claim', 'wiki_task_complete',
      'wiki_task_create', 'wiki_task_list', 'wiki_task_update', 'wiki_tree', 'wiki_update', 'wiki_restore',
    ].sort());
    for (const name of ['wiki_create', 'wiki_update', 'wiki_append', 'wiki_move', 'wiki_delete', 'wiki_restore', 'wiki_task_create', 'wiki_task_claim', 'wiki_task_update', 'wiki_task_complete']) {
      const tool = tools.find((item) => item.name === name);
      assert.equal(tool.annotations?.readOnlyHint, false, `${name} не должен объявляться только для чтения`);
    }
    const listTool = tools.find((item) => item.name === 'wiki_task_list');
    assert.equal(listTool.annotations?.readOnlyHint, true);

    const status = await client.callTool({ name: 'wiki_status', arguments: {} });
    assert.notEqual(status.isError, true, textOf(status));
    assert.equal(status.structuredContent.write.enabled, true);
    assert.deepEqual(status.structuredContent.write.allowedPrefixes, ['Память']);
    assert.equal(status.structuredContent.write.tasksPrefix, 'Память/Задачи');
    assert.equal(status.structuredContent.write.backupDir, backupDir);
    assert.match(textOf(status), /Запись: включена; пространства: Память/);
    assert.match(textOf(status), /MCP-сервер Wiki\.js \(чтение и запись\)/);

    const forbidden = await client.callTool({ name: 'wiki_create', arguments: { path: 'Пример/Хак', title: 'Хак', content: 'текст' } });
    assert.equal(forbidden.isError, true);
    assert.match(textOf(forbidden), /вне разрешённых для записи/);
    const traversal = await client.callTool({ name: 'wiki_create', arguments: { path: 'Память/../Пример/Хак', title: 'Хак', content: 'текст' } });
    assert.equal(traversal.isError, true);
    assert.match(textOf(traversal), /Недопустимый путь/);
    assert.equal(fake.seen.some((request) => /\bmutation\b/u.test(JSON.parse(request.body).query)), false, 'запрещённые пути не доходят до мутаций');

    const content = '# Идея\n\nЧерновик мысли.';
    const created = await client.callTool({
      name: 'wiki_create',
      arguments: { path: 'Память/Заметки/Идея', title: 'Идея', content, description: 'Заметка', tags: ['идея', 'память', 'Идея'] },
    });
    assert.notEqual(created.isError, true, textOf(created));
    const cp = created.structuredContent;
    assert.equal(cp.created, true);
    assert.equal(cp.path, 'Память/Заметки/Идея');
    assert.equal(cp.locale, 'ru');
    assert.equal(cp.isPublished, false, 'по умолчанию создаётся черновик');
    assert.equal(cp.contentChars, content.length);
    assert.deepEqual(cp.tags, ['идея', 'память'], 'теги очищаются от дублей без учёта регистра');
    assert.ok(cp.updatedAt.length > 0);
    const stored = fake.pages.find((page) => page.path === 'Память/Заметки/Идея');
    assert.equal(stored.isPublished, false);
    assert.equal(stored.content, content);
    const firstUpdatedAt = cp.updatedAt;

    const duplicate = await client.callTool({ name: 'wiki_create', arguments: { path: 'Память/Заметки/Идея', title: 'Идея', content: 'x' } });
    assert.equal(duplicate.isError, true);
    assert.match(textOf(duplicate), /уже существует/);
    const draftRead = await client.callTool({ name: 'wiki_read', arguments: { path: 'Память/Заметки/Идея' } });
    assert.equal(draftRead.isError, true);
    assert.match(textOf(draftRead), /не опубликована/);

    const stale = await client.callTool({
      name: 'wiki_update',
      arguments: { path: 'Память/Заметки/Идея', expected_updated_at: '2026-01-01T00:00:00.000Z', content: 'новое' },
    });
    assert.equal(stale.isError, true);
    assert.match(textOf(stale), /Конфликт версий/);
    assert.match(textOf(stale), /сейчас 2026-12-14T16:00:01\.000Z/);
    assert.equal(fake.pages.find((page) => page.path === 'Память/Заметки/Идея').content, content, 'конфликт ничего не меняет');

    const publishedContent = '# Идея\n\nОпубликованная мысль.';
    const updated = await client.callTool({
      name: 'wiki_update',
      arguments: { path: 'Память/Заметки/Идея', expected_updated_at: firstUpdatedAt, content: publishedContent, publish: true, tags: ['идея'] },
    });
    assert.notEqual(updated.isError, true, textOf(updated));
    const up = updated.structuredContent;
    assert.equal(up.updated, true);
    assert.deepEqual([...up.changedFields].sort(), ['content', 'publish', 'tags'].sort());
    assert.ok(up.backup.endsWith('.md'));
    assert.notEqual(up.updatedAt, firstUpdatedAt);
    assert.equal(up.contentChars, publishedContent.length);
    assert.equal(fs.readFileSync(path.join(backupDir, up.backup), 'utf8'), content, 'бэкап содержит прежнюю версию');
    const backupMeta = JSON.parse(fs.readFileSync(path.join(backupDir, up.backup.replace(/\.md$/u, '.json')), 'utf8'));
    assert.equal(backupMeta.path, 'Память/Заметки/Идея');
    assert.equal(backupMeta.isPublished, false);
    assert.match(backupMeta.reason, /^update: /);

    const readBack = await client.callTool({ name: 'wiki_read', arguments: { path: 'Память/Заметки/Идея' } });
    assert.notEqual(readBack.isError, true, textOf(readBack));
    assert.equal(readBack.structuredContent.content, publishedContent);
    assert.equal(readBack.structuredContent.published, true);
    const found = await client.callTool({ name: 'wiki_search', arguments: { query: 'Опубликованная мысль' } });
    assert.notEqual(found.isError, true, textOf(found));
    assert.ok(found.structuredContent.results.some((hit) => hit.path === 'Память/Заметки/Идея'), 'опубликованная страница видна поиску сразу');

    const noop = await client.callTool({ name: 'wiki_update', arguments: { path: 'Память/Заметки/Идея', expected_updated_at: up.updatedAt, content: publishedContent } });
    assert.notEqual(noop.isError, true, textOf(noop));
    assert.equal(noop.structuredContent.updated, false);
    assert.equal(noop.structuredContent.backup, null);
    assert.deepEqual(noop.structuredContent.changedFields, []);

    const appended = await client.callTool({
      name: 'wiki_append',
      arguments: { path: 'Память/Заметки/Идея', text: 'Вторая запись.', expected_updated_at: up.updatedAt },
    });
    assert.notEqual(appended.isError, true, textOf(appended));
    const ap = appended.structuredContent;
    assert.equal(ap.appended, true);
    assert.equal(ap.previousUpdatedAt, up.updatedAt);
    assert.equal(ap.addedChars, '\n\nВторая запись.'.length);
    assert.equal(fake.pages.find((page) => page.path === 'Память/Заметки/Идея').content, `${publishedContent}\n\nВторая запись.`);
    assert.ok(fs.existsSync(path.join(backupDir, ap.backup)));
    const staleAppend = await client.callTool({ name: 'wiki_append', arguments: { path: 'Память/Заметки/Идея', text: 'x', expected_updated_at: up.updatedAt } });
    assert.equal(staleAppend.isError, true);
    assert.match(textOf(staleAppend), /Конфликт версий/);

    const outsideUpdate = await client.callTool({ name: 'wiki_update', arguments: { path: 'Пример/Работа/Индекс', expected_updated_at: 'x', content: 'x' } });
    assert.equal(outsideUpdate.isError, true);
    assert.match(textOf(outsideUpdate), /вне разрешённых для записи/);
    const forbiddenTaskPrefix = await client.callTool({ name: 'wiki_update', arguments: { path: 'Пример/Работа/Индекс', expected_updated_at: 'x', title: 'x' } });
    assert.equal(forbiddenTaskPrefix.isError, true);
    assert.match(textOf(forbiddenTaskPrefix), /вне разрешённых для записи/);
    assert.equal(fake.pages.find((page) => page.path === 'Пример/Работа/Индекс').content, PAGES[0].content, 'страницы вне пространства записи не тронуты');
  } finally {
    await client.close();
    await new Promise((resolve) => fake.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('режим записи: wiki_move, wiki_restore и wiki_delete — защита, бэкапы и сохранение метаданных', async () => {
  const fake = await startFakeWiki(PAGES);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wikijs-agent-memory-lifecycle-'));
  const backupDir = path.join(dir, 'backups');
  const { client } = await startClient(fake.port, { WIKIJS_WRITE: '1', WIKIJS_BACKUP_DIR: backupDir });
  try {
    const sourcePath = 'Память/Заметки/Источник';
    const created = await client.callTool({
      name: 'wiki_create',
      arguments: { path: sourcePath, title: 'Источник 1', content: '# Версия 1', description: 'Описание 1', tags: ['тег1'], publish: true },
    });
    assert.notEqual(created.isError, true, textOf(created));
    const pageId = created.structuredContent.id;
    const v1UpdatedAt = created.structuredContent.updatedAt;
    fake.histories[pageId] = {
      trail: [{ versionId: 501, versionDate: '2026-12-14T16:00:00.000Z', authorId: 1, authorName: 'Administrator', actionType: 'initial' }],
      contents: { 501: '# Версия 1' },
    };
    const updated = await client.callTool({
      name: 'wiki_update',
      arguments: { path: sourcePath, expected_updated_at: v1UpdatedAt, title: 'Источник 2', content: '# Версия 2', description: 'Описание 2', tags: ['тег2', 'тег3'], publish: true },
    });
    assert.notEqual(updated.isError, true, textOf(updated));
    const v2UpdatedAt = updated.structuredContent.updatedAt;
    assert.notEqual(v2UpdatedAt, v1UpdatedAt);
    assert.ok(updated.structuredContent.changedFields.includes('title'));

    const blocker = await client.callTool({ name: 'wiki_create', arguments: { path: 'Память/Занято', title: 'Занято', content: 'чужое место', publish: true } });
    assert.notEqual(blocker.isError, true, textOf(blocker));

    const staleMove = await client.callTool({
      name: 'wiki_move',
      arguments: { path: sourcePath, new_path: 'Память/Архив/Источник-новый', expected_updated_at: v1UpdatedAt },
    });
    assert.equal(staleMove.isError, true);
    assert.match(textOf(staleMove), /Конфликт версий/);
    assert.equal(fake.pages.find((page) => page.id === pageId).path, sourcePath, 'конфликт не меняет путь');

    const outsideMove = await client.callTool({
      name: 'wiki_move',
      arguments: { path: sourcePath, new_path: 'Пример/Хак', expected_updated_at: v2UpdatedAt },
    });
    assert.equal(outsideMove.isError, true);
    assert.match(textOf(outsideMove), /вне разрешённых для записи/);
    const sourceOutsideMove = await client.callTool({
      name: 'wiki_move',
      arguments: { path: 'Пример/Работа/Индекс', new_path: 'Память/Индекс', expected_updated_at: 'x' },
    });
    assert.equal(sourceOutsideMove.isError, true);
    assert.match(textOf(sourceOutsideMove), /вне разрешённых для записи/);
    assert.equal(fake.pages.find((page) => page.id === 1).path, 'Пример/Работа/Индекс');

    const occupiedMove = await client.callTool({
      name: 'wiki_move',
      arguments: { path: sourcePath, new_path: 'Память/Занято', expected_updated_at: v2UpdatedAt },
    });
    assert.equal(occupiedMove.isError, true);
    assert.match(textOf(occupiedMove), /уже существует/);
    assert.equal(fake.pages.find((page) => page.id === pageId).path, sourcePath);

    const newPath = 'Память/Архив/Источник-новый';
    const moved = await client.callTool({
      name: 'wiki_move',
      arguments: { path: sourcePath, new_path: newPath, expected_updated_at: v2UpdatedAt },
    });
    assert.notEqual(moved.isError, true, textOf(moved));
    const mv = moved.structuredContent;
    assert.equal(mv.moved, true);
    assert.equal(mv.id, pageId);
    assert.equal(mv.fromPath, sourcePath);
    assert.equal(mv.fromLocale, 'ru');
    assert.equal(mv.path, newPath);
    assert.equal(mv.locale, 'ru');
    assert.equal(mv.title, 'Источник 2', 'заголовок при перемещении не меняется');
    assert.ok(mv.backup.endsWith('.md'));
    const movedPage = fake.pages.find((page) => page.id === pageId);
    assert.equal(movedPage.path, newPath);
    assert.equal(movedPage.content, '# Версия 2');
    assert.equal(movedPage.title, 'Источник 2');
    assert.equal(fs.readFileSync(path.join(backupDir, mv.backup), 'utf8'), '# Версия 2');
    const moveMeta = JSON.parse(fs.readFileSync(path.join(backupDir, mv.backup.replace(/\.md$/u, '.json')), 'utf8'));
    assert.equal(moveMeta.path, sourcePath);
    assert.match(moveMeta.reason, /^move: /);
    const movedAt = mv.updatedAt;

    const noopMove = await client.callTool({
      name: 'wiki_move',
      arguments: { path: newPath, new_path: newPath, expected_updated_at: movedAt },
    });
    assert.notEqual(noopMove.isError, true, textOf(noopMove));
    assert.equal(noopMove.structuredContent.moved, false);
    assert.equal(noopMove.structuredContent.backup, null);
    assert.equal(fake.pages.find((page) => page.id === pageId).updatedAt, movedAt, 'перемещение в тот же путь ничего не пишет');

    const missingVersion = await client.callTool({
      name: 'wiki_restore',
      arguments: { path: newPath, version_id: 999, expected_updated_at: movedAt },
    });
    assert.equal(missingVersion.isError, true);
    assert.match(textOf(missingVersion), /Версия 999 .* не найдена/);

    const staleRestore = await client.callTool({
      name: 'wiki_restore',
      arguments: { path: newPath, version_id: 501, expected_updated_at: v2UpdatedAt },
    });
    assert.equal(staleRestore.isError, true);
    assert.match(textOf(staleRestore), /Конфликт версий/);
    const outsideRestore = await client.callTool({
      name: 'wiki_restore',
      arguments: { path: 'Пример/Работа/Индекс', version_id: 21, expected_updated_at: 'x' },
    });
    assert.equal(outsideRestore.isError, true);
    assert.match(textOf(outsideRestore), /вне разрешённых для записи/);

    const restored = await client.callTool({
      name: 'wiki_restore',
      arguments: { path: newPath, version_id: 501, expected_updated_at: movedAt },
    });
    assert.notEqual(restored.isError, true, textOf(restored));
    const rs = restored.structuredContent;
    assert.equal(rs.restored, true);
    assert.equal(rs.id, pageId);
    assert.equal(rs.versionId, 501);
    assert.equal(rs.previousUpdatedAt, movedAt);
    assert.notEqual(rs.updatedAt, movedAt);
    assert.equal(rs.contentChars, '# Версия 1'.length);
    assert.ok(rs.backup.endsWith('.md'));
    const restoredPage = fake.pages.find((page) => page.id === pageId);
    assert.equal(restoredPage.content, '# Версия 1', 'восстанавливается текст сохранённой версии');
    assert.equal(restoredPage.title, 'Источник 2', 'текущий заголовок сохраняется');
    assert.equal(restoredPage.description, 'Описание 2', 'текущее описание сохраняется');
    assert.deepEqual(restoredPage.tags, ['тег2', 'тег3'], 'текущие теги сохраняются');
    assert.equal(restoredPage.isPublished, true, 'публикация сохраняется');
    assert.equal(restoredPage.path, newPath);
    assert.equal(fs.readFileSync(path.join(backupDir, rs.backup), 'utf8'), '# Версия 2', 'бэкап перед откатом содержит прежний текст');
    const restoreMeta = JSON.parse(fs.readFileSync(path.join(backupDir, rs.backup.replace(/\.md$/u, '.json')), 'utf8'));
    assert.equal(restoreMeta.reason, 'restore: version 501');
    assert.equal(fake.seen.some((request) => {
      const parsed = JSON.parse(request.body);
      return typeof parsed.query === 'string' && /pages\s*\{\s*restore\(/u.test(parsed.query);
    }), false, 'wiki_restore не вызывает pages.restore, который затёр бы теги');

    const noopRestore = await client.callTool({
      name: 'wiki_restore',
      arguments: { path: newPath, version_id: 501, expected_updated_at: rs.updatedAt },
    });
    assert.notEqual(noopRestore.isError, true, textOf(noopRestore));
    assert.equal(noopRestore.structuredContent.restored, false);
    assert.equal(noopRestore.structuredContent.backup, null);
    assert.equal(fake.pages.find((page) => page.id === pageId).updatedAt, rs.updatedAt);

    const noConfirm = await client.callTool({
      name: 'wiki_delete',
      arguments: { path: newPath, expected_updated_at: rs.updatedAt, confirm: false },
    });
    assert.equal(noConfirm.isError, true);
    assert.match(textOf(noConfirm), /подтверждение confirm=true/);
    assert.ok(fake.pages.some((page) => page.id === pageId), 'без подтверждения страница не удаляется');

    const staleDelete = await client.callTool({
      name: 'wiki_delete',
      arguments: { path: newPath, expected_updated_at: movedAt, confirm: true },
    });
    assert.equal(staleDelete.isError, true);
    assert.match(textOf(staleDelete), /Конфликт версий/);
    assert.ok(fake.pages.some((page) => page.id === pageId), 'при конфликте страница не удаляется');

    const outsideDelete = await client.callTool({
      name: 'wiki_delete',
      arguments: { path: 'Пример/Работа/Индекс', expected_updated_at: 'x', confirm: true },
    });
    assert.equal(outsideDelete.isError, true);
    assert.match(textOf(outsideDelete), /вне разрешённых для записи/);
    assert.ok(fake.pages.some((page) => page.id === 1));

    const deleted = await client.callTool({
      name: 'wiki_delete',
      arguments: { path: newPath, expected_updated_at: rs.updatedAt, confirm: true },
    });
    assert.notEqual(deleted.isError, true, textOf(deleted));
    const dl = deleted.structuredContent;
    assert.equal(dl.deleted, true);
    assert.equal(dl.id, pageId);
    assert.equal(dl.path, newPath);
    assert.equal(dl.locale, 'ru');
    assert.equal(dl.title, 'Источник 2');
    assert.equal(dl.previousUpdatedAt, rs.updatedAt);
    assert.ok(dl.backup.endsWith('.md'));
    assert.equal(fake.pages.some((page) => page.id === pageId), false, 'страница удалена в вики');
    assert.equal(fs.readFileSync(path.join(backupDir, dl.backup), 'utf8'), '# Версия 1', 'бэкап удаления содержит последний текст');
    const deleteMeta = JSON.parse(fs.readFileSync(path.join(backupDir, dl.backup.replace(/\.md$/u, '.json')), 'utf8'));
    assert.equal(deleteMeta.reason, 'delete');
    assert.deepEqual(deleteMeta.tags, ['тег2', 'тег3']);
    assert.equal(fake.seen.some((request) => {
      const parsed = JSON.parse(request.body);
      return typeof parsed.query === 'string' && /pages\s*\{\s*delete\(/u.test(parsed.query) && parsed.variables?.id === pageId;
    }), true, 'wiki_delete вызывает pages.delete для нужного id');
    assert.equal(fs.readdirSync(backupDir).filter((name) => name.endsWith('.md')).length, 4, 'бэкапы: update, move, restore, delete; неудачные и пустые вызовы копий не создают');
  } finally {
    await client.close();
    await new Promise((resolve) => fake.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('режим записи: память задач wiki_task_* с арендой, обновлением и завершением', async () => {
  const invalidTask = {
    id: 99, path: 'Память/Задачи/не-задача', title: 'Не задача', description: '', locale: 'ru', isPublished: true,
    updatedAt: '2026-12-01T00:00:00.000Z', tags: [], content: '# Просто страница без front matter',
  };
  const fake = await startFakeWiki([...structuredClone(PAGES), invalidTask]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wikijs-agent-memory-tasks-'));
  const backupDir = path.join(dir, 'backups');
  const env = { WIKIJS_WRITE: '1', WIKIJS_BACKUP_DIR: backupDir };
  const { client } = await startClient(fake.port, env);
  try {
    const empty = await client.callTool({ name: 'wiki_task_list', arguments: {} });
    assert.notEqual(empty.isError, true, textOf(empty));
    assert.equal(empty.structuredContent.total, 0);
    assert.equal(empty.structuredContent.skipped, 1, 'страница без front matter пропущена');
    assert.deepEqual(empty.structuredContent.tasks, []);
    assert.match(textOf(empty), /Задач не найдено/);

    const first = await client.callTool({
      name: 'wiki_task_create',
      arguments: {
        title: 'Проверить бэкап Wiki.js', body: 'Прогнать `npm test` и проверить восстановление.', priority: 'high',
        links: ['Пример/Работа/Индекс'],
      },
    });
    assert.notEqual(first.isError, true, textOf(first));
    const t1 = first.structuredContent.task;
    assert.equal(first.structuredContent.created, true);
    assert.equal(t1.id, 'проверить-бэкап-wiki-js');
    assert.equal(t1.path, 'Память/Задачи/проверить-бэкап-wiki-js');
    assert.equal(t1.status, 'todo');
    assert.equal(t1.priority, 'high');
    assert.equal(t1.owner, '');
    assert.equal(t1.lease_until, '');
    assert.deepEqual(t1.depends_on, []);
    assert.deepEqual(t1.links, ['Пример/Работа/Индекс']);
    assert.equal(t1.body, 'Прогнать `npm test` и проверить восстановление.');
    const storedTask = fake.pages.find((page) => page.path === t1.path);
    assert.equal(storedTask.isPublished, true, 'задачи сразу опубликованы');
    assert.deepEqual(storedTask.tags, ['задача']);
    assert.match(storedTask.content, /^---\nid: "проверить-бэкап-wiki-js"\n/);
    assert.match(storedTask.content, /\nstatus: "todo"\n/);
    const readTask = await client.callTool({ name: 'wiki_task_list', arguments: { status: 'todo' } });
    assert.equal(readTask.structuredContent.total, 1);

    const second = await client.callTool({ name: 'wiki_task_create', arguments: { title: 'Проверить бэкап Wiki.js', body: 'Вторая задача.', priority: 'low' } });
    assert.notEqual(second.isError, true, textOf(second));
    const t2 = second.structuredContent.task;
    assert.equal(t2.id, 'проверить-бэкап-wiki-js-2', 'совпавший слаг получает числовой суффикс');
    const third = await client.callTool({ name: 'wiki_task_create', arguments: { title: 'Ручная задача', slug: 'task-ручной', body: 'Третья.' } });
    assert.notEqual(third.isError, true, textOf(third));
    const t3 = third.structuredContent.task;
    assert.equal(t3.id, 'task-ручной');
    assert.equal(t3.priority, 'normal');
    const badSlug = await client.callTool({ name: 'wiki_task_create', arguments: { title: 'Плохой слаг', slug: '../плохо' } });
    assert.equal(badSlug.isError, true);
    assert.match(textOf(badSlug), /slug задачи может содержать/);

    const all = await client.callTool({ name: 'wiki_task_list', arguments: {} });
    assert.equal(all.structuredContent.total, 3);
    assert.equal(all.structuredContent.returned, 3);
    assert.equal(all.structuredContent.skipped, 1);
    assert.deepEqual(all.structuredContent.tasks.map((task) => task.id), [t1.id, t3.id, t2.id], 'high → normal → low');
    assert.equal(all.structuredContent.tasks[0].body, t1.body);
    assert.match(textOf(all), /\[todo\] проверить-бэкап-wiki-js — Проверить бэкап Wiki\.js \(приоритет high, без владельца\)/);
    const highOnly = await client.callTool({ name: 'wiki_task_list', arguments: { priority: 'high' } });
    assert.deepEqual(highOnly.structuredContent.tasks.map((task) => task.id), [t1.id]);
    const limited = await client.callTool({ name: 'wiki_task_list', arguments: { limit: 1 } });
    assert.equal(limited.structuredContent.total, 3);
    assert.equal(limited.structuredContent.returned, 1);
    assert.equal(limited.structuredContent.tasks[0].id, t1.id);

    const claimed = await client.callTool({ name: 'wiki_task_claim', arguments: { id: t1.id, owner: 'agent-1' } });
    assert.notEqual(claimed.isError, true, textOf(claimed));
    const c1 = claimed.structuredContent.task;
    assert.equal(claimed.structuredContent.claimed, true);
    assert.equal(c1.status, 'in_progress');
    assert.equal(c1.owner, 'agent-1');
    assert.ok(Date.parse(c1.lease_until) > Date.now());
    const busy = await client.callTool({ name: 'wiki_task_claim', arguments: { id: t1.id, owner: 'agent-2' } });
    assert.equal(busy.isError, true);
    assert.match(textOf(busy), /уже в работе у agent-1/);
    const renewed = await client.callTool({ name: 'wiki_task_claim', arguments: { id: t1.id, owner: 'agent-1', lease_minutes: 60 } });
    assert.notEqual(renewed.isError, true, textOf(renewed));
    assert.equal(renewed.structuredContent.task.owner, 'agent-1');
    assert.ok(Date.parse(renewed.structuredContent.task.lease_until) >= Date.parse(c1.lease_until));
    const claimBackup = fs.readdirSync(backupDir).filter((name) => name.endsWith('.json'));
    assert.ok(claimBackup.length >= 1, 'перед claim сохранён бэкап');
    assert.ok(claimBackup.some((name) => fs.readFileSync(path.join(backupDir, name), 'utf8').includes('"reason": "task-claim"')));

    const blocked = await client.callTool({
      name: 'wiki_task_update',
      arguments: { id: t1.id, status: 'blocked', append_note: 'Ждём доступа к PostgreSQL.' },
    });
    assert.notEqual(blocked.isError, true, textOf(blocked));
    const bt = blocked.structuredContent.task;
    assert.equal(bt.status, 'blocked');
    assert.equal(bt.lease_until, '', 'блокировка снимает аренду');
    assert.equal(bt.owner, 'agent-1');
    assert.match(bt.body, /Ждём доступа к PostgreSQL\.$/);
    const claimBlocked = await client.callTool({ name: 'wiki_task_claim', arguments: { id: t1.id, owner: 'agent-2' } });
    assert.equal(claimBlocked.isError, true);
    assert.match(textOf(claimBlocked), /заблокирована/);

    const reopened = await client.callTool({ name: 'wiki_task_update', arguments: { id: t1.id, status: 'todo', priority: 'normal' } });
    assert.notEqual(reopened.isError, true, textOf(reopened));
    assert.equal(reopened.structuredContent.task.status, 'todo');
    assert.equal(reopened.structuredContent.task.owner, '');
    assert.equal(reopened.structuredContent.task.priority, 'normal');
    const staleUpdate = await client.callTool({
      name: 'wiki_task_update', arguments: { id: t1.id, status: 'done', expected_updated_at: c1.updated },
    });
    assert.equal(staleUpdate.isError, true);
    assert.match(textOf(staleUpdate), /Конфликт версий задачи/);
    const claimedAgain = await client.callTool({ name: 'wiki_task_claim', arguments: { id: t1.path, owner: 'agent-2', lease_minutes: 15 } });
    assert.notEqual(claimedAgain.isError, true, textOf(claimedAgain));
    assert.equal(claimedAgain.structuredContent.task.id, t1.id);
    assert.equal(claimedAgain.structuredContent.task.owner, 'agent-2');

    const wrongOwner = await client.callTool({ name: 'wiki_task_complete', arguments: { id: t1.id, owner: 'agent-1', result: 'не должен пройти' } });
    assert.equal(wrongOwner.isError, true);
    assert.match(textOf(wrongOwner), /числится за agent-2/);
    const completed = await client.callTool({ name: 'wiki_task_complete', arguments: { id: t1.id, owner: 'agent-2', result: 'Готово: тесты прошли.' } });
    assert.notEqual(completed.isError, true, textOf(completed));
    const done = completed.structuredContent.task;
    assert.equal(completed.structuredContent.completed, true);
    assert.equal(done.status, 'done');
    assert.equal(done.lease_until, '');
    assert.equal(done.owner, 'agent-2');
    assert.match(done.body, /Готово: тесты прошли\.$/);
    assert.equal(done.created, t1.created);
    assert.equal(done.updated !== t1.updated, true);
    const completeAgain = await client.callTool({ name: 'wiki_task_complete', arguments: { id: t1.id } });
    assert.equal(completeAgain.isError, true);
    assert.match(textOf(completeAgain), /уже выполнена/);
    assert.equal(fs.readdirSync(backupDir).some((name) => {
      if (!name.endsWith('.json')) return false;
      return fs.readFileSync(path.join(backupDir, name), 'utf8').includes('"reason": "task-complete"');
    }), true, 'завершение задачи сохранило бэкап');

    const open = await client.callTool({ name: 'wiki_task_list', arguments: { status: 'open' } });
    assert.equal(open.structuredContent.total, 2);
    assert.equal(open.structuredContent.tasks.some((task) => task.id === t1.id), false);
    const doneList = await client.callTool({ name: 'wiki_task_list', arguments: { status: 'done' } });
    assert.deepEqual(doneList.structuredContent.tasks.map((task) => task.id), [t1.id]);
    assert.equal(doneList.structuredContent.tasks[0].status, 'done');
    const lowList = await client.callTool({ name: 'wiki_task_list', arguments: { priority: 'low' } });
    assert.deepEqual(lowList.structuredContent.tasks.map((task) => task.id), [t2.id]);

    const noteOnly = await client.callTool({ name: 'wiki_task_update', arguments: { id: t2.id, append_note: 'Пока ждёт.' } });
    assert.notEqual(noteOnly.isError, true, textOf(noteOnly));
    assert.equal(noteOnly.structuredContent.task.body, 'Вторая задача.\n\nПока ждёт.');
    assert.equal(noteOnly.structuredContent.task.status, 'todo');
    const nothing = await client.callTool({ name: 'wiki_task_update', arguments: { id: t2.id } });
    assert.equal(nothing.isError, true);
    assert.match(textOf(nothing), /Укажите, что изменить/);
    const unknown = await client.callTool({ name: 'wiki_task_claim', arguments: { id: 'нет-такой-задачи', owner: 'agent-1' } });
    assert.equal(unknown.isError, true);
    assert.match(textOf(unknown), /не найдена/);
    const outsideTask = await client.callTool({ name: 'wiki_task_update', arguments: { id: '../../Пример/Работа/Индекс', status: 'done' } });
    assert.equal(outsideTask.isError, true);
    assert.match(textOf(outsideTask), /Недопустимый идентификатор или путь задачи/);
    assert.equal(fake.pages.find((page) => page.path === 'Пример/Работа/Индекс').content, PAGES[0].content, 'задача вне пространства задач не тронута');
  } finally {
    await client.close();
    await new Promise((resolve) => fake.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function knowledgeCardPage(idNumber, domain, slug, frontMatter, body, updatedAt = '2026-12-20T10:00:00.000Z') {
  return {
    id: idNumber,
    path: `Память/Рецепты/${domain}/${slug}`,
    title: `${domain}.${slug}`,
    description: '',
    locale: 'ru',
    isPublished: true,
    updatedAt,
    tags: ['рецепт', 'bsl', domain],
    content: `---\n${frontMatter}\n---\n\n${body}`,
  };
}

const KNOWLEDGE_PAGES = [
  knowledgeCardPage(101, 'data', 'transactional-document-chain',
    'schema: knowledge-card/v1\nid: data.transactional-document-chain\n'
    + 'title: "Атомарно создать и провести цепочку документов"\nkind: навык\nstatus: verified\ndomain: data\n'
    + 'summary: "Одна транзакция объединяет несколько взаимосвязанных документов."\n'
    + 'aliases: ["цепочка документов", "атомарное проведение"]',
    '# [Навык] Атомарная цепочка\n\n'
    + '## Когда применять\n\nКогда нужно атомарно провести несколько документов. ТЕЛО_МАРКЕР_ЦЕПОЧКА\n\n'
    + '## Суть\n\nОдна транзакция объединяет реализацию, счёт-фактуру и приобретение. Ёлка.\n\n'
    + '## Связанные\n\n- [Табличная часть](data.document-tabular-section-fill-workflow)\n'
    + '- [Несуществующая](data.missing-card)\n- Память/Рецепты/security/privileged-mode\n\n'
    + '## Альтернативы\n\n- [Старое решение](data.deprecated-old)\n\n'
    + '## Доказательства\n\nСмотрите Память/Код/нечитаемый-путь — автоматически не читается.'),
  knowledgeCardPage(102, 'data', 'document-tabular-section-fill-workflow',
    'schema: knowledge-card/v1\nid: data.document-tabular-section-fill-workflow\n'
    + 'title: Заполнение табличной части из выбора\nkind: навык\nstatus: draft\ndomain: data\n'
    + 'summary: Заполнить строки документа из формы выбора и остатков.\n'
    + 'aliases: ["заполнить тч", "остатки"]',
    '# [Навык] Табличная часть\n\n## Суть\n\nКратко о заполнении табличной части. ТЕЛО_МАРКЕР_ТЧ\n\n'
    + '## Длинный раздел\n\n' + Array.from({ length: 12 }, (_, index) => `Строка ${index + 1}: текст для проверки окна чтения.`).join('\n')
    + '\n\n## Хвост\n\nФИНАЛЬНАЯ_МЕТКА_ТЧ.'),
  knowledgeCardPage(103, 'security', 'privileged-mode',
    'schema: knowledge-card/v1\nid: security.privileged-mode\n'
    + 'title: Широкий привилегированный режим\nkind: антипример\nstatus: legacy-caution\ndomain: security\n'
    + 'summary: Опасный антипример с глобальным привилегированным режимом.\n'
    + 'aliases: ["привилегированный режим"]',
    '# [Антипример] Привилегии\n\n## Суть\n\nНе включайте привилегированный режим глобально. Транзакция не спасёт.'),
  knowledgeCardPage(104, 'data', 'deprecated-old',
    'schema: knowledge-card/v1\nid: data.deprecated-old\n'
    + 'title: Старое решение\nkind: решение\nstatus: deprecated\ndomain: data\n'
    + 'summary: Устаревшее решение для сравнения.\naliases: []',
    '# [Решение] Старое\n\nТранзакция и документы устарели.'),
  knowledgeCardPage(105, 'data', 'broken-yaml',
    'schema: knowledge-card/v1\nid: data.broken-yaml\n  - плохо',
    '# СекретнаяКарточка\n\nНЕ_ДОЛЖНО_ПОПАСТЬ_В_ДИАГНОСТИКУ'),
  knowledgeCardPage(106, 'data', 'future-card',
    'schema: knowledge-card/v2\nid: data.future-card\ntitle: Будущее\nkind: навык\nstatus: verified\ndomain: data\nsummary: s\naliases: []',
    '# Будущая карточка\n\nНЕ_ДОЛЖНО_ПОПАСТЬ_В_ВЫДАЧУ'),
  {
    id: 107, path: 'Память/Рецепты/Индекс', title: 'Индекс рецептов', description: '', locale: 'ru',
    isPublished: true, updatedAt: '2026-12-20T10:00:00.000Z', tags: ['индекс'],
    content: '# Индекс\n\nСлужебная страница, не карточка. НЕ_ДОЛЖНО_ПОПАСТЬ_В_ВЫДАЧУ',
  },
  {
    id: 108, path: 'Память/Рецепты/data/no-frontmatter', title: 'Без схемы', description: '', locale: 'ru',
    isPublished: true, updatedAt: '2026-12-20T10:00:00.000Z', tags: [],
    content: '# Без front matter\n\nНЕ_ДОЛЖНО_ПОПАСТЬ_В_ВЫДАЧУ',
  },
];

test('P0: знания knowledge-card/v1 — поиск, чтение, связи, кэш, диагностика и single-flight', async () => {
  const fake = await startFakeWiki(KNOWLEDGE_PAGES);
  const { client } = await startClient(fake.port, { WIKIJS_PREFETCH: '0', WIKIJS_CACHE_TTL_MS: '5000' });
  let secondClient;
  try {
    // Без предварительного tools/list клиент не знает outputSchema и не проверяет structuredContent.
    const { tools } = await client.listTools();
    const relatedSchema = tools.find((tool) => tool.name === 'wiki_knowledge_related').outputSchema;
    assert.deepEqual(relatedSchema.properties.items.items.required.includes('tags'), true);
    assert.deepEqual(relatedSchema.properties.items.items.required.includes('updated_at'), true);
    const parseRequest = (entry) => JSON.parse(entry.body);
    const singleByPathRequests = (cardPath) => fake.seen.filter((entry) => {
      if (entry.method !== 'POST') return false;
      const parsed = parseRequest(entry);
      return String(parsed.query).includes('singleByPath') && parsed.variables?.path === cardPath;
    }).length;

    const [first, second, third] = await Promise.all([
      client.callTool({ name: 'wiki_knowledge_search', arguments: { query: 'транзакция' } }),
      client.callTool({ name: 'wiki_knowledge_search', arguments: { query: 'транзакция' } }),
      client.callTool({ name: 'wiki_knowledge_search', arguments: { query: 'транзакция' } }),
    ]);
    for (const result of [first, second, third]) {
      assert.notEqual(result.isError, true, textOf(result));
      assert.ok(Array.isArray(result.structuredContent.items));
      assert.equal(result.structuredContent.items[0].id, 'data.transactional-document-chain');
      assert.equal(result.structuredContent.items[0].status, 'verified');
      assert.equal(result.structuredContent.items[0].domain, 'data');
      assert.equal(typeof result.structuredContent.items[0].updated_at, 'string');
      assert.equal(typeof result.structuredContent.items[0].path, 'string');
      assert.ok(Array.isArray(result.structuredContent.items[0].tags));
      const serialized = JSON.stringify(result.structuredContent);
      assert.equal(serialized.includes('ТЕЛО_МАРКЕР_ЦЕПОЧКА'), false, 'поиск не возвращает тело карточки');
      assert.equal(serialized.includes('НЕ_ДОЛЖНО_ПОПАСТЬ_В_ВЫДАЧУ'), false, 'битые и чужие схемы не попадают в выдачу');
      assert.equal(textOf(result).includes('ТЕЛО_МАРКЕР_ЦЕПОЧКА'), false);
    }
    assert.equal(singleByPathRequests('Память/Рецепты/data/transactional-document-chain'), 1, 'одновременные холодные запросы читают карточку один раз');
    const beforeSecond = fake.seen.length;
    const cached = await client.callTool({ name: 'wiki_knowledge_search', arguments: { query: 'транзакция' } });
    assert.notEqual(cached.isError, true, textOf(cached));
    assert.equal(fake.seen.length, beforeSecond, 'повторный поиск в пределах TTL не ходит в Wiki');

    const alias = await client.callTool({ name: 'wiki_knowledge_search', arguments: { query: 'атомарное проведение' } });
    assert.equal(alias.structuredContent.items[0].id, 'data.transactional-document-chain');
    const yo = await client.callTool({ name: 'wiki_knowledge_search', arguments: { query: 'елка' } });
    assert.equal(yo.structuredContent.items[0].id, 'data.transactional-document-chain', 'ё/е нормализуется');
    const filtered = await client.callTool({ name: 'wiki_knowledge_search', arguments: { query: '', domain: ['data'], status: 'verified' } });
    assert.notEqual(filtered.isError, true, textOf(filtered));
    assert.deepEqual(filtered.structuredContent.items.map((item) => item.id), ['data.transactional-document-chain']);
    assert.deepEqual(filtered.structuredContent.filters, { domain: ['data'], kind: [], status: ['verified'] });
    const emptyWithoutFilter = await client.callTool({ name: 'wiki_knowledge_search', arguments: { query: '   ' } });
    assert.equal(emptyWithoutFilter.isError, true);
    assert.equal(emptyWithoutFilter.structuredContent.error.code, 'INVALID_ARGUMENT');
    const tooLarge = await client.callTool({ name: 'wiki_knowledge_search', arguments: { query: 'транзакция', limit: 51 } });
    assert.equal(tooLarge.isError, true);
    assert.equal(tooLarge.structuredContent.error.code, 'INVALID_ARGUMENT');
    const badKind = await client.callTool({ name: 'wiki_knowledge_search', arguments: { query: 'транзакция', kind: 'нет-такого' } });
    assert.equal(badKind.isError, true);
    assert.equal(badKind.structuredContent.error.code, 'INVALID_ARGUMENT');
    const paged = await client.callTool({ name: 'wiki_knowledge_search', arguments: { query: 'транзакция', limit: 1, offset: 1 } });
    assert.equal(paged.structuredContent.items.length, 1);
    assert.equal(paged.structuredContent.hasMore, true);
    assert.equal(paged.structuredContent.nextOffset, 2);

    const full = await client.callTool({ name: 'wiki_knowledge_get', arguments: { id: 'data.transactional-document-chain' } });
    assert.notEqual(full.isError, true, textOf(full));
    assert.equal(full.structuredContent.id, 'data.transactional-document-chain');
    assert.equal(full.structuredContent.title, 'Атомарно создать и провести цепочку документов');
    assert.equal(full.structuredContent.status, 'verified');
    assert.deepEqual(full.structuredContent.aliases, ['цепочка документов', 'атомарное проведение']);
    assert.match(full.structuredContent.content, /^# \[Навык\] Атомарная цепочка/);
    assert.equal(full.structuredContent.content.includes('schema: knowledge-card/v1'), false, 'front matter не дублируется в теле');
    assert.match(full.structuredContent.content, /ТЕЛО_МАРКЕР_ЦЕПОЧКА/);
    assert.equal(full.structuredContent.truncated, false);
    assert.equal(full.structuredContent.hasMore, false);
    assert.equal(full.structuredContent.nextOffset, null);

    const section = await client.callTool({ name: 'wiki_knowledge_get', arguments: { id: 'data.transactional-document-chain', section: 'суть' } });
    assert.notEqual(section.isError, true, textOf(section));
    assert.equal(section.structuredContent.section, 'Суть');
    assert.match(section.structuredContent.content, /^## Суть/);
    assert.equal(section.structuredContent.content.includes('ТЕЛО_МАРКЕР_ЦЕПОЧКА'), false);
    const unknownSection = await client.callTool({ name: 'wiki_knowledge_get', arguments: { id: 'data.transactional-document-chain', section: 'Нет такого' } });
    assert.equal(unknownSection.isError, true);
    assert.equal(unknownSection.structuredContent.error.code, 'SECTION_NOT_FOUND');

    const window1 = await client.callTool({
      name: 'wiki_knowledge_get',
      arguments: { id: 'data.document-tabular-section-fill-workflow', section: 'Длинный раздел', max_chars: 60 },
    });
    assert.notEqual(window1.isError, true, textOf(window1));
    assert.equal(window1.structuredContent.truncated, true);
    assert.equal(window1.structuredContent.hasMore, true);
    assert.equal(window1.structuredContent.nextOffset, window1.structuredContent.end);
    const window2 = await client.callTool({
      name: 'wiki_knowledge_get',
      arguments: { id: 'data.document-tabular-section-fill-workflow', section: 'Длинный раздел', offset: window1.structuredContent.nextOffset, max_chars: 60 },
    });
    assert.notEqual(window2.isError, true, textOf(window2));
    assert.equal(window2.structuredContent.offset, window1.structuredContent.end);
    assert.equal(window2.structuredContent.content, window1.structuredContent.content ? (await client.callTool({
      name: 'wiki_knowledge_get',
      arguments: { id: 'data.document-tabular-section-fill-workflow', section: 'Длинный раздел', max_chars: 2000 },
    })).structuredContent.content.slice(window2.structuredContent.offset, window2.structuredContent.end) : '');

    const missing = await client.callTool({ name: 'wiki_knowledge_get', arguments: { id: 'data.missing-card' } });
    assert.equal(missing.isError, true);
    assert.equal(missing.structuredContent.error.code, 'KNOWLEDGE_NOT_FOUND');
    assert.match(textOf(missing), /не найдено/);
    const future = await client.callTool({ name: 'wiki_knowledge_get', arguments: { id: 'data.future-card' } });
    assert.equal(future.isError, true);
    assert.equal(future.structuredContent.error.code, 'KNOWLEDGE_NOT_FOUND');
    const broken = await client.callTool({ name: 'wiki_knowledge_get', arguments: { id: 'data.broken-yaml' } });
    assert.equal(broken.isError, true);
    assert.equal(broken.structuredContent.error.code, 'KNOWLEDGE_INVALID');
    assert.match(textOf(broken), /не найдено/);
    assert.equal(textOf(broken).includes('СекретнаяКарточка'), false);
    const arbitrary = await client.callTool({ name: 'wiki_knowledge_get', arguments: { id: 'Память/Реестр/что-угодно' } });
    assert.equal(arbitrary.isError, true);

    const related = await client.callTool({ name: 'wiki_knowledge_related', arguments: { id: 'data.transactional-document-chain' } });
    assert.notEqual(related.isError, true, textOf(related));
    const relatedItems = related.structuredContent.items;
    assert.ok(relatedItems.some((item) => item.id === 'data.document-tabular-section-fill-workflow' && item.relation === 'related' && item.missing === false));
    assert.ok(relatedItems.some((item) => item.id === 'security.privileged-mode' && item.relation === 'related'));
    assert.ok(relatedItems.some((item) => item.id === 'data.deprecated-old' && item.relation === 'alternative'));
    assert.ok(relatedItems.some((item) => item.missing === true && item.target === 'data.missing-card'));
    for (const item of relatedItems) {
      if (item.missing) {
        assert.equal(item.tags, null);
        assert.equal(item.updated_at, null);
      } else {
        assert.ok(Array.isArray(item.tags) && item.tags.length > 0, 'разрешённая связь отдаёт теги');
        assert.equal(typeof item.updated_at, 'string');
      }
    }
    assert.equal(JSON.stringify(related.structuredContent).includes('ТЕЛО_МАРКЕР'), false, 'связи не возвращают тело');
    const fallback = await client.callTool({ name: 'wiki_knowledge_related', arguments: { id: 'data.document-tabular-section-fill-workflow', limit: 2 } });
    assert.notEqual(fallback.isError, true, textOf(fallback));
    assert.equal(fallback.structuredContent.items.length, 2);
    assert.ok(fallback.structuredContent.items.every((item) => item.relation === 'same-domain' || item.relation === 'related'));
    assert.ok(fallback.structuredContent.items.some((item) => item.relation === 'same-domain'));
    const sameDomain = fallback.structuredContent.items.find((item) => item.relation === 'same-domain');
    assert.ok(Array.isArray(sameDomain.tags) && sameDomain.tags.length > 0);
    assert.equal(typeof sameDomain.updated_at, 'string');

    const status = await client.callTool({ name: 'wiki_status', arguments: {} });
    assert.notEqual(status.isError, true, textOf(status));
    assert.equal(status.structuredContent.knowledge.indexed, 4);
    assert.equal(status.structuredContent.knowledge.invalid, 1);
    assert.equal(status.structuredContent.knowledge.skippedSchema, 1);
    assert.ok(status.structuredContent.knowledge.invalidItems.some((item) => item.path === 'Память/Рецепты/data/broken-yaml'));
    assert.equal(JSON.stringify(status.structuredContent.knowledge).includes('НЕ_ДОЛЖНО_ПОПАСТЬ_В_ДИАГНОСТИКУ'), false);

    // Новый процесс восстанавливает индекс из Wiki, а не из локального файла;
    // на нём же проверяем обновление по updated_at после TTL.
    const restarted = await startClient(fake.port, { WIKIJS_PREFETCH: '0', WIKIJS_CACHE_TTL_MS: '30' });
    secondClient = restarted.client;
    const restored = await secondClient.callTool({ name: 'wiki_knowledge_search', arguments: { query: 'атомарное проведение' } });
    assert.notEqual(restored.isError, true, textOf(restored));
    assert.equal(restored.structuredContent.items[0].id, 'data.transactional-document-chain');
    const cardPath = 'Память/Рецепты/data/deprecated-old';
    const beforeUpdateReads = singleByPathRequests(cardPath);
    const readsBefore = singleByPathRequests('Память/Рецепты/data/transactional-document-chain');
    const target = fake.pages.find((page) => page.path === cardPath);
    target.content = target.content.replace('Транзакция и документы устарели.', 'ОБНОВЛЕННЫЙ_МАРКЕР_КАРТОЧКИ');
    target.title = 'Старое решение';
    target.updatedAt = '2026-12-20T11:00:00.000Z';
    let updated;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      updated = await secondClient.callTool({ name: 'wiki_knowledge_search', arguments: { query: 'обновленный_маркер_карточки' } });
      if (updated.structuredContent?.items?.some((item) => item.id === 'data.deprecated-old')) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(updated.structuredContent.items.some((item) => item.id === 'data.deprecated-old'));
    assert.equal(singleByPathRequests(cardPath), beforeUpdateReads + 1, 'изменённая карточка перечитана');
    assert.equal(singleByPathRequests('Память/Рецепты/data/transactional-document-chain'), readsBefore, 'неизменённая карточка не перечитывается');
    assert.equal(fake.seen.some((entry) => entry.method === 'POST' && /\bmutation\b/u.test(String(parseRequest(entry).query))), false, 'P0 не пишет в Wiki');
  } finally {
    await client.close();
    if (secondClient !== undefined) await secondClient.close();
    await new Promise((resolve) => fake.server.close(resolve));
  }
});

test('Регрессия: limit в pages.list не скрывает страницы с id больше 185 от дерева, статуса, поиска и знаний', async () => {
  const older = [{
    id: 1, path: 'Пример/Работа/Индекс', title: 'Индекс', description: '', locale: 'ru', isPublished: true,
    updatedAt: '2026-12-01T00:00:00.000Z', tags: [], content: '# Индекс\n\nСтарая страница.',
  }];
  const freshPages = [
    {
      id: 190, path: 'Пример/Работа/Свежая_страница', title: 'Свежая страница', description: '', locale: 'ru', isPublished: true,
      updatedAt: '2026-12-20T20:00:00.000Z', tags: ['свежая'], content: '# Свежая\n\nМАРКЕР_СВЕЖЕЙ_СТРАНИЦЫ_ПОСЛЕ_УСЕЧЕНИЯ.',
    },
    knowledgeCardPage(233, 'security', 'privileged-mode',
      'schema: knowledge-card/v1\nid: security.privileged-mode\n'
      + 'title: Широкий привилегированный режим\nkind: антипример\nstatus: legacy-caution\ndomain: security\n'
      + 'summary: Свежий антипример после id 185.\naliases: ["привилегированный режим"]',
      '# [Антипример] Привилегии\n\n## Суть\n\nСвежая карточка после усечённой выдачи.'),
    knowledgeCardPage(234, 'data', 'fresh-card',
      'schema: knowledge-card/v1\nid: data.fresh-card\n'
      + 'title: Свежая карточка\nkind: навык\nstatus: verified\ndomain: data\n'
      + 'summary: Свежая карточка данных.\naliases: []',
      '# [Навык] Свежая карточка\n\n## Суть\n\nМАРКЕР_СВЕЖЕЙ_КАРТОЧКИ_ПОСЛЕ_УСЕЧЕНИЯ.'),
  ];
  const fake = await startFakeWiki([...older, ...freshPages], { truncatedListAt: 185 });
  const { client } = await startClient(fake.port, { WIKIJS_PREFETCH: '0', WIKIJS_CACHE_TTL_MS: '5000' });
  try {
    await client.listTools();
    const tree = await client.callTool({ name: 'wiki_tree', arguments: {} });
    assert.notEqual(tree.isError, true, textOf(tree));
    assert.equal(tree.structuredContent.count, 4);
    assert.ok(tree.structuredContent.pages.some((page) => page.id === 190));
    assert.ok(tree.structuredContent.pages.some((page) => page.id === 233));

    const status = await client.callTool({ name: 'wiki_status', arguments: {} });
    assert.notEqual(status.isError, true, textOf(status));
    assert.equal(status.structuredContent.wiki.pages, 4);
    assert.equal(status.structuredContent.wiki.published, 4);

    const found = await client.callTool({ name: 'wiki_search', arguments: { query: 'МАРКЕР_СВЕЖЕЙ_СТРАНИЦЫ_ПОСЛЕ_УСЕЧЕНИЯ' } });
    assert.notEqual(found.isError, true, textOf(found));
    assert.deepEqual(found.structuredContent.results.map((hit) => hit.id), [190]);

    const cards = await client.callTool({ name: 'wiki_knowledge_search', arguments: { query: '', kind: 'антипример', status: 'legacy-caution' } });
    assert.notEqual(cards.isError, true, textOf(cards));
    assert.deepEqual(cards.structuredContent.items.map((item) => item.id), ['security.privileged-mode']);
    const freshCard = await client.callTool({ name: 'wiki_knowledge_search', arguments: { query: 'МАРКЕР_СВЕЖЕЙ_КАРТОЧКИ_ПОСЛЕ_УСЕЧЕНИЯ' } });
    assert.notEqual(freshCard.isError, true, textOf(freshCard));
    assert.deepEqual(freshCard.structuredContent.items.map((item) => item.id), ['data.fresh-card']);
  } finally {
    await client.close();
    await new Promise((resolve) => fake.server.close(resolve));
  }
});

test('P0 нагрузочный smoke: 40 параллельных search/get без ошибок и шторма GraphQL', async () => {
  const fake = await startFakeWiki(KNOWLEDGE_PAGES);
  const { client } = await startClient(fake.port, { WIKIJS_PREFETCH: '0', WIKIJS_CACHE_TTL_MS: '5000' });
  try {
    const singleByPathRequests = (cardPath) => fake.seen.filter((entry) => {
      if (entry.method !== 'POST') return false;
      try {
        const parsed = JSON.parse(entry.body);
        return String(parsed.query).includes('singleByPath') && parsed.variables?.path === cardPath;
      } catch {
        return false;
      }
    }).length;
    const targetPath = 'Память/Рецепты/data/transactional-document-chain';
    const searches = await Promise.all(Array.from({ length: 30 }, (_, index) => client.callTool({
      name: 'wiki_knowledge_search',
      arguments: { query: index % 3 === 0 ? 'документы' : index % 3 === 1 ? 'транзакция' : 'атомарное проведение', limit: 5 },
    })));
    for (const result of searches) {
      assert.notEqual(result.isError, true, textOf(result));
      assert.ok(Array.isArray(result.structuredContent.items));
      assert.equal(JSON.stringify(result.structuredContent).includes('ТЕЛО_МАРКЕР'), false);
    }
    assert.equal(singleByPathRequests(targetPath), 1, 'холодные параллельные search читают карточку один раз');
    const readsBefore = singleByPathRequests(targetPath);
    const gets = await Promise.all(Array.from({ length: 20 }, () => client.callTool({
      name: 'wiki_knowledge_get', arguments: { id: 'data.transactional-document-chain' },
    })));
    for (const result of gets) {
      assert.notEqual(result.isError, true, textOf(result));
      assert.equal(result.structuredContent.id, 'data.transactional-document-chain');
      assert.match(result.structuredContent.content, /ТЕЛО_МАРКЕР_ЦЕПОЧКА/);
    }
    assert.equal(singleByPathRequests(targetPath), readsBefore + 1, 'одновременные get одной карточки объединены single-flight');
    assert.equal(fake.seen.some((entry) => entry.method === 'POST' && /\bmutation\b/u.test(String(JSON.parse(entry.body).query))), false);
    const status = await client.callTool({ name: 'wiki_status', arguments: {} });
    assert.notEqual(status.isError, true, textOf(status));
    assert.ok(status.structuredContent.knowledge.cacheEntries <= status.structuredContent.knowledge.maxCards);
    assert.ok(status.structuredContent.knowledge.cacheBytes <= status.structuredContent.knowledge.maxBytes);
  } finally {
    await client.close();
    await new Promise((resolve) => fake.server.close(resolve));
  }
});

function codeTestPages() {
  const sha = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
  const page = (idNumber, pagePath, content, updatedAt = '2026-12-20T12:00:00.000Z') => ({
    id: idNumber, path: pagePath, title: pagePath.split('/').pop(), description: '', locale: 'ru',
    isPublished: true, updatedAt, tags: ['код'], content,
  });
  const structured = (schemaObject, language = 'json') => `# Служебная страница\n\n\`\`\`${language} source-shard\n${JSON.stringify(schemaObject, null, 2)}\n\`\`\`\n`;
  const shardContent = (title, startLine, lines) => [
    `# [Код] ${title}`, '',
    '```bsl source-shard-shard',
    ...lines.map((text, index) => `${String(startLine + index).padStart(6, '0')}|${text}`),
    '```', '',
  ].join('\n');
  const m01Lines = Array.from({ length: 160 }, (_, index) => {
    const n = index + 1;
    if (n === 5) return 'Процедура ДемоМетод()';
    if (n === 30) return 'Процедура Дубль()';
    if (n === 40) return 'Процедура Дубль()';
    if (n === 50) return 'Асинх Процедура АсинхМетод()';
    if (n === 70) return 'Функция ГраничныйМетод() Экспорт';
    if (n === 72) return '\tДемо-строка 72: КОД_МАРКЕР_M01_72 с табуляцией   ';
    if (n === 73) return '';
    return `Демо-строка ${n}: код модуля M01.`;
  });
  const m02Lines = Array.from({ length: 20 }, (_, index) => `Демо-строка ${index + 1}: код модуля M02.`);
  const shardM01Path1 = 'Память/Код/audit-dsh/2026-12-20/71/M01/Шард-001';
  const shardM01Path2 = 'Память/Код/audit-dsh/2026-12-20/71/M01/Шард-002';
  const shardM02Path = 'Память/Код/audit-dsh/2026-12-20/71/M02/Шард-001';
  const m01Part1 = { id: 'Шард-001', path: shardM01Path1, startLine: 1, endLine: 80, sha256: sha(m01Lines.slice(0, 80).join('\n')) };
  const m01Part2 = { id: 'Шард-002', path: shardM01Path2, startLine: 81, endLine: 160, sha256: sha(m01Lines.slice(80).join('\n')) };
  const m02Part = { id: 'Шард-001', path: shardM02Path, startLine: 1, endLine: 20, sha256: sha(m02Lines.join('\n')) };
  const archiveManifest = {
    schema: 'source-shard/v1',
    corpus: 'audit-dsh',
    version: '2026-12-20',
    archive: '71',
    sha256: sha('demo archive binary'),
    object: { kind: 'externalDataProcessor', name: 'Демо-обработка' },
    modules: [
      {
        id: 'M01', role: 'object', relativePath: 'Ext/ObjectModule.bsl', lineCount: 160, sha256: sha(m01Lines.join('\n')),
        shards: [m01Part1, m01Part2],
        symbols: [
          { name: 'ДемоМетод', kind: 'procedure', startLine: 5, endLine: 20, shards: [{ id: 'Шард-001', startLine: 5, endLine: 20, localStart: 5, localEnd: 20 }] },
          {
            name: 'ГраничныйМетод', kind: 'function', export: true, startLine: 70, endLine: 95, aliases: ['граница шардов'],
            shards: [
              { id: 'Шард-001', startLine: 70, endLine: 80, localStart: 70, localEnd: 80 },
              { id: 'Шард-002', startLine: 81, endLine: 95, localStart: 1, localEnd: 15 },
            ],
          },
          { name: 'Дубль', kind: 'procedure', startLine: 30, endLine: 32 },
          { name: 'Дубль', kind: 'procedure', startLine: 40, endLine: 42 },
          { name: 'АсинхМетод', kind: 'procedure', async: true, startLine: 50, endLine: 60 },
        ],
      },
      {
        id: 'M02', role: 'form', relativePath: 'Forms/Форма/Ext/Form/Module.bsl', lineCount: 20, sha256: sha(m02Lines.join('\n')),
        shards: [m02Part],
        symbols: [{ name: 'КороткийМетод', kind: 'function', startLine: 1, endLine: 3 }],
      },
    ],
  };
  const manifestPath = 'Память/Код/audit-dsh/2026-12-20/71/Манифест';
  const pointerPath = 'Память/Код/audit-dsh/Индекс';
  const pages = [
    page(301, 'Память/Код/Индекс', structured({
      schema: 'source-shard/v1', kind: 'catalog',
      corpora: [{ corpus: 'audit-dsh', pointerPath }],
    })),
    page(302, pointerPath, structured({
      schema: 'source-shard/v1', kind: 'pointer', corpus: 'audit-dsh', activeVersion: '2026-12-20',
      archives: [{ code: '71', manifestPath }],
    }), '2026-12-20T11:00:00.000Z'),
    page(303, manifestPath, structured(archiveManifest)),
    page(304, shardM01Path1, shardContent('audit-dsh 2026-12-20 · 71 · M01 · Шард-001', 1, m01Lines.slice(0, 80))),
    page(305, shardM01Path2, shardContent('audit-dsh 2026-12-20 · 71 · M01 · Шард-002', 81, m01Lines.slice(80))),
    page(306, shardM02Path, shardContent('audit-dsh 2026-12-20 · 71 · M02 · Шард-001', 1, m02Lines)),
  ];
  // Дополнительные корпуса для структурированных ошибок.
  pages.push(
    page(310, 'Память/Код/bad-schema/Индекс', structured({
      schema: 'source-shard/v1', kind: 'pointer', corpus: 'bad-schema', activeVersion: '2026-12-20',
      archives: [{ code: '9', manifestPath: 'Память/Код/bad-schema/2026-12-20/9/Манифест' }],
    })),
    page(311, 'Память/Код/bad-schema/2026-12-20/9/Манифест', structured({ schema: 'source-shard/v9', corpus: 'bad-schema', version: '2026-12-20', archive: '9', modules: [] })),
    page(312, 'Память/Код/corrupt/Индекс', structured({
      schema: 'source-shard/v1', kind: 'pointer', corpus: 'corrupt', activeVersion: '2026-12-20',
      archives: [{ code: '9', manifestPath: 'Память/Код/corrupt/2026-12-20/9/Манифест' }],
    })),
    page(313, 'Память/Код/corrupt/2026-12-20/9/Манифест', structured({
      schema: 'source-shard/v1', corpus: 'corrupt', version: '2026-12-20', archive: '9',
      modules: [{
        id: 'M01', lineCount: 2,
        shards: [{ id: 'Шард-001', path: 'Память/Код/corrupt/2026-12-20/9/M01/Шард-001', startLine: 1, endLine: 2, sha256: sha('неверный текст') }],
        symbols: [{ name: 'Сломанный', kind: 'procedure', startLine: 1, endLine: 2 }],
      }],
    })),
    page(314, 'Память/Код/corrupt/2026-12-20/9/M01/Шард-001', shardContent('corrupt', 1, ['Первая строка', 'Вторая строка'])),
    page(315, 'Память/Код/missing/Индекс', structured({
      schema: 'source-shard/v1', kind: 'pointer', corpus: 'missing', activeVersion: '2026-12-20', archives: [],
    })),
    page(316, 'Память/Код/no-shard/Индекс', structured({
      schema: 'source-shard/v1', kind: 'pointer', corpus: 'no-shard', activeVersion: '2026-12-20',
      archives: [{ code: '9', manifestPath: 'Память/Код/no-shard/2026-12-20/9/Манифест' }],
    })),
    page(317, 'Память/Код/no-shard/2026-12-20/9/Манифест', structured({
      schema: 'source-shard/v1', corpus: 'no-shard', version: '2026-12-20', archive: '9',
      modules: [{
        id: 'M01', lineCount: 2,
        shards: [{ id: 'Шард-001', path: 'Память/Код/no-shard/2026-12-20/9/M01/Шард-001', startLine: 1, endLine: 2 }],
        symbols: [{ name: 'НетШарда', kind: 'procedure', startLine: 1, endLine: 2 }],
      }],
    })),
  );
  return {
    pages, m01Lines, m02Lines,
    paths: { shardM01Path1, shardM01Path2, shardM02Path, manifestPath, pointerPath },
  };
}

test('P1: холодный код source-shard/v1 — outline/search/read, границы, SHA, ошибки, LRU и single-flight', async () => {
  const fixture = codeTestPages();
  const fake = await startFakeWiki(fixture.pages);
  const { client } = await startClient(fake.port, { WIKIJS_PREFETCH: '0', WIKIJS_CACHE_TTL_MS: '5000' });
  try {
    const parsedBody = (entry) => JSON.parse(entry.body);
    const requestsFor = (cardPath) => fake.seen.filter((entry) => {
      if (entry.method !== 'POST') return false;
      try {
        const parsed = parsedBody(entry);
        return String(parsed.query).includes('singleByPath') && parsed.variables?.path === cardPath;
      } catch {
        return false;
      }
    }).length;

    const outline = await client.callTool({ name: 'wiki_code_outline', arguments: { corpus: 'audit-dsh', archive: '71' } });
    assert.notEqual(outline.isError, true, textOf(outline));
    assert.equal(outline.structuredContent.version, '2026-12-20');
    assert.equal(outline.structuredContent.archive.code, '71');
    assert.equal(outline.structuredContent.modules.length, 2);
    const outlineSymbols = outline.structuredContent.symbols;
    assert.equal(outlineSymbols.length, 6);
    const boundaryOutline = outlineSymbols.find((symbol) => symbol.name === 'ГраничныйМетод');
    assert.equal(boundaryOutline.module, 'M01');
    assert.equal(boundaryOutline.kind, 'function');
    assert.equal(boundaryOutline.export, true);
    assert.equal(boundaryOutline.startLine, 70);
    assert.equal(boundaryOutline.endLine, 95);
    assert.equal(boundaryOutline.shards.length, 2);
    assert.equal(boundaryOutline.shards[0].localStart, 70);
    assert.equal(outlineSymbols.find((symbol) => symbol.name === 'АсинхМетод').async, true);
    assert.equal(JSON.stringify(outline.structuredContent).includes('КОД_МАРКЕР_M01_72'), false, 'outline не читает шарды');
    assert.equal(requestsFor(fixture.paths.shardM01Path1), 0, 'outline не обращается к шардам');
    assert.equal(requestsFor(fixture.paths.shardM01Path2), 0);
    const onlyModule = await client.callTool({ name: 'wiki_code_outline', arguments: { corpus: 'audit-dsh', archive: '71', module: 'M02' } });
    assert.notEqual(onlyModule.isError, true, textOf(onlyModule));
    assert.deepEqual(onlyModule.structuredContent.modules.map((module) => module.id), ['M02']);
    assert.deepEqual(onlyModule.structuredContent.symbols.map((symbol) => symbol.name), ['КороткийМетод']);
    const outlineMissingArchive = await client.callTool({ name: 'wiki_code_outline', arguments: { corpus: 'audit-dsh', archive: '999' } });
    assert.equal(outlineMissingArchive.isError, true);
    assert.equal(outlineMissingArchive.structuredContent.error.code, 'NOT_FOUND');
    const outlineMissingCorpus = await client.callTool({ name: 'wiki_code_outline', arguments: { corpus: 'nope', archive: '1' } });
    assert.equal(outlineMissingCorpus.isError, true);
    assert.equal(outlineMissingCorpus.structuredContent.error.code, 'NOT_FOUND');
    const outlineMissingModule = await client.callTool({ name: 'wiki_code_outline', arguments: { corpus: 'audit-dsh', archive: '71', module: 'M99' } });
    assert.equal(outlineMissingModule.isError, true);
    assert.equal(outlineMissingModule.structuredContent.error.code, 'NOT_FOUND');

    const search = await client.callTool({ name: 'wiki_code_search', arguments: { query: 'ГраничныйМетод' } });
    assert.notEqual(search.isError, true, textOf(search));
    assert.equal(search.structuredContent.items[0].name, 'ГраничныйМетод');
    assert.equal(search.structuredContent.items[0].module, 'M01');
    assert.equal(search.structuredContent.items[0].startLine, 70);
    assert.equal(JSON.stringify(search.structuredContent).includes('КОД_МАРКЕР_M01_72'), false, 'поиск кода не возвращает BSL');
    assert.equal(requestsFor(fixture.paths.shardM01Path1), 0, 'поиск не читает шарды');
    const aliasSearch = await client.callTool({ name: 'wiki_code_search', arguments: { query: 'граница шардов' } });
    assert.equal(aliasSearch.structuredContent.items[0].name, 'ГраничныйМетод');
    const moduleSearch = await client.callTool({ name: 'wiki_code_search', arguments: { query: 'короткий', corpus: 'audit-dsh', module: 'M02' } });
    assert.deepEqual(moduleSearch.structuredContent.items.map((item) => item.name), ['КороткийМетод']);
    const filterModule = await client.callTool({ name: 'wiki_code_search', arguments: { query: '', corpus: 'audit-dsh', archive: '71', module: 'M02' } });
    assert.notEqual(filterModule.isError, true, textOf(filterModule));
    assert.deepEqual(filterModule.structuredContent.items.map((item) => item.name), ['КороткийМетод']);
    const pagedSearch = await client.callTool({ name: 'wiki_code_search', arguments: { query: 'ДемоМетод', limit: 1 } });
    assert.equal(pagedSearch.structuredContent.items.length, 1);
    const tooBigSearch = await client.callTool({ name: 'wiki_code_search', arguments: { query: 'Демо', limit: 51 } });
    assert.equal(tooBigSearch.isError, true);
    assert.equal(tooBigSearch.structuredContent.error.code, 'INVALID_ARGUMENT');
    const emptySearch = await client.callTool({ name: 'wiki_code_search', arguments: { query: '' } });
    assert.equal(emptySearch.isError, true);

    // Усечение по max_lines: читаем только первый шард, второй не запрашивается.
    const truncated = await client.callTool({
      name: 'wiki_code_read',
      arguments: { corpus: 'audit-dsh', archive: '71', module: 'M01', symbol: 'ГраничныйМетод', max_lines: 10 },
    });
    assert.notEqual(truncated.isError, true, textOf(truncated));
    assert.equal(truncated.structuredContent.mode, 'symbol');
    assert.equal(truncated.structuredContent.requested.fromLine, 70);
    assert.equal(truncated.structuredContent.requested.toLine, 95);
    assert.equal(truncated.structuredContent.startLine, 70);
    assert.equal(truncated.structuredContent.endLine, 79);
    assert.equal(truncated.structuredContent.lines.length, 10);
    assert.equal(truncated.structuredContent.truncated, true);
    assert.equal(truncated.structuredContent.limitedBy, 'lines');
    assert.equal(truncated.structuredContent.hasMore, true);
    assert.equal(truncated.structuredContent.nextFromLine, 80);
    assert.equal(requestsFor(fixture.paths.shardM01Path1), 1);
    assert.equal(requestsFor(fixture.paths.shardM01Path2), 0, 'лишний шард не читается при усечении');
    assert.equal(truncated.structuredContent.bsl, fixture.m01Lines.slice(69, 79).join('\n'));

    const continued = await client.callTool({
      name: 'wiki_code_read',
      arguments: { corpus: 'audit-dsh', archive: '71', module: 'M01', symbol: 'ГраничныйМетод', from_line: 70, to_line: 95, max_lines: 10 },
    });
    assert.equal(continued.isError, true, 'нельзя одновременно symbol и диапазон');
    const range = await client.callTool({
      name: 'wiki_code_read',
      arguments: { corpus: 'audit-dsh', archive: '71', module: 'M01', from_line: 72, to_line: 75 },
    });
    assert.notEqual(range.isError, true, textOf(range));
    assert.equal(range.structuredContent.startLine, 72);
    assert.equal(range.structuredContent.endLine, 75);
    assert.deepEqual(range.structuredContent.lines.map((line) => line.line), [72, 73, 74, 75]);
    assert.equal(range.structuredContent.lines[0].text, '\tДемо-строка 72: КОД_МАРКЕР_M01_72 с табуляцией   ');
    assert.equal(range.structuredContent.lines[1].text, '');
    assert.equal(range.structuredContent.lines.length, 4, 'возвращаются только запрошенные строки');
    assert.equal(range.structuredContent.bsl, fixture.m01Lines.slice(71, 75).join('\n'));
    assert.equal(requestsFor(fixture.paths.shardM01Path1), 1, 'шард уже в LRU');
    assert.equal(requestsFor(fixture.paths.shardM01Path2), 0);

    const fullSymbol = await client.callTool({
      name: 'wiki_code_read',
      arguments: { corpus: 'audit-dsh', archive: '71', module: 'M01', symbol: 'ГраничныйМетод' },
    });
    assert.notEqual(fullSymbol.isError, true, textOf(fullSymbol));
    assert.equal(fullSymbol.structuredContent.startLine, 70);
    assert.equal(fullSymbol.structuredContent.endLine, 95);
    assert.equal(fullSymbol.structuredContent.lines.length, 26);
    assert.equal(fullSymbol.structuredContent.bsl, fixture.m01Lines.slice(69, 95).join('\n'));
    assert.equal(fullSymbol.structuredContent.shards.length, 2);
    assert.ok(fullSymbol.structuredContent.shards.every((shard) => shard.verified === true));
    assert.equal(fullSymbol.structuredContent.integrity.sha256, true);
    assert.equal(fullSymbol.structuredContent.sliceSha256, crypto.createHash('sha256').update(fixture.m01Lines.slice(69, 95).join('\n'), 'utf8').digest('hex'));
    assert.equal(requestsFor(fixture.paths.shardM01Path2), 1, 'второй шард прочитан для склейки символа');

    const charLimit = await client.callTool({
      name: 'wiki_code_read',
      arguments: { corpus: 'audit-dsh', archive: '71', module: 'M01', from_line: 1, to_line: 5, max_chars: 5 },
    });
    assert.notEqual(charLimit.isError, true, textOf(charLimit));
    assert.equal(charLimit.structuredContent.lines.length, 1, 'мягкий лимит возвращает хотя бы одну полную строку');
    assert.equal(charLimit.structuredContent.truncated, true);
    assert.equal(charLimit.structuredContent.limitedBy, 'chars');
    assert.equal(charLimit.structuredContent.nextFromLine, 2);

    const ambiguous = await client.callTool({ name: 'wiki_code_read', arguments: { corpus: 'audit-dsh', archive: '71', module: 'M01', symbol: 'Дубль' } });
    assert.equal(ambiguous.isError, true);
    assert.equal(ambiguous.structuredContent.error.code, 'AMBIGUOUS_SYMBOL');
    assert.equal(ambiguous.structuredContent.error.details.candidates.length, 2);
    const noSymbol = await client.callTool({ name: 'wiki_code_read', arguments: { corpus: 'audit-dsh', archive: '71', module: 'M01', symbol: 'НетТакого' } });
    assert.equal(noSymbol.isError, true);
    assert.equal(noSymbol.structuredContent.error.code, 'NOT_FOUND');
    const badRange = await client.callTool({ name: 'wiki_code_read', arguments: { corpus: 'audit-dsh', archive: '71', module: 'M01', from_line: 1, to_line: 999 } });
    assert.equal(badRange.isError, true);
    assert.equal(badRange.structuredContent.error.code, 'INVALID_RANGE');
    const badRangeOrder = await client.callTool({ name: 'wiki_code_read', arguments: { corpus: 'audit-dsh', archive: '71', module: 'M01', from_line: 5, to_line: 1 } });
    assert.equal(badRangeOrder.isError, true);
    assert.equal(badRangeOrder.structuredContent.error.code, 'INVALID_RANGE');
    const noMode = await client.callTool({ name: 'wiki_code_read', arguments: { corpus: 'audit-dsh', archive: '71', module: 'M01' } });
    assert.equal(noMode.isError, true);
    assert.equal(noMode.structuredContent.error.code, 'INVALID_ARGUMENT');

    const badSchema = await client.callTool({ name: 'wiki_code_read', arguments: { corpus: 'bad-schema', archive: '9', module: 'M01', from_line: 1, to_line: 1 } });
    assert.equal(badSchema.isError, true);
    assert.equal(badSchema.structuredContent.error.code, 'SCHEMA_UNSUPPORTED');
    const corrupt = await client.callTool({ name: 'wiki_code_read', arguments: { corpus: 'corrupt', archive: '9', module: 'M01', from_line: 1, to_line: 2 } });
    assert.equal(corrupt.isError, true);
    assert.equal(corrupt.structuredContent.error.code, 'INTEGRITY_ERROR');
    const missingVersion = await client.callTool({ name: 'wiki_code_read', arguments: { corpus: 'missing', archive: '9', module: 'M01', from_line: 1, to_line: 1 } });
    assert.equal(missingVersion.isError, true);
    assert.equal(missingVersion.structuredContent.error.code, 'NOT_FOUND');
    const missingShard = await client.callTool({ name: 'wiki_code_read', arguments: { corpus: 'no-shard', archive: '9', module: 'M01', from_line: 1, to_line: 2 } });
    assert.equal(missingShard.isError, true);
    assert.equal(missingShard.structuredContent.error.code, 'NOT_FOUND');
    assert.equal(textOf(corrupt).includes('Первая строка'), false, 'ошибка не раскрывает содержимое шарда');

    // Конкурентные холодные чтения одного шарда объединяются single-flight.
    const m02Before = requestsFor(fixture.paths.shardM02Path);
    const parallelReads = await Promise.all(Array.from({ length: 8 }, () => client.callTool({
      name: 'wiki_code_read', arguments: { corpus: 'audit-dsh', archive: '71', module: 'M02', from_line: 1, to_line: 3 },
    })));
    for (const result of parallelReads) assert.notEqual(result.isError, true, textOf(result));
    assert.equal(requestsFor(fixture.paths.shardM02Path), m02Before + 1, 'восемь одновременных чтений читают шард один раз');
    assert.equal(parallelReads.every((result) => result.structuredContent.bsl === fixture.m02Lines.slice(0, 3).join('\n')), true);

    const repeated = await client.callTool({ name: 'wiki_code_read', arguments: { corpus: 'audit-dsh', archive: '71', module: 'M02', from_line: 1, to_line: 3 } });
    assert.notEqual(repeated.isError, true, textOf(repeated));
    assert.equal(requestsFor(fixture.paths.shardM02Path), m02Before + 1, 'повторное чтение берёт шард из LRU');

    // Legacy-поиск и полный аудит не читают машинное хранилище кода; прямой wiki_read работает.
    const legacySearch = await client.callTool({ name: 'wiki_search', arguments: { query: 'КОД_МАРКЕР_M01_72' } });
    assert.notEqual(legacySearch.isError, true, textOf(legacySearch));
    assert.equal(legacySearch.structuredContent.results.some((hit) => hit.path.startsWith('Память/Код')), false);
    const legacyAudit = await client.callTool({ name: 'wiki_audit', arguments: { stale_days: 3650 } });
    assert.notEqual(legacyAudit.isError, true, textOf(legacyAudit));
    assert.equal(JSON.stringify(legacyAudit.structuredContent).includes('Память/Код'), false);
    const directRead = await client.callTool({ name: 'wiki_read', arguments: { path: fixture.paths.shardM01Path1 } });
    assert.notEqual(directRead.isError, true, textOf(directRead));
    assert.match(directRead.structuredContent.content, /КОД_МАРКЕР_M01_72/);
  } finally {
    await client.close();
    await new Promise((resolve) => fake.server.close(resolve));
  }
});

test('P1: недоступность Wiki при чтении кода — структурированная ошибка без токена', async () => {
  const fixture = codeTestPages();
  const fake = await startFakeWiki(fixture.pages);
  const { client } = await startClient(fake.port, { WIKIJS_PREFETCH: '0' });
  try {
    await new Promise((resolve) => fake.server.close(resolve));
    const failed = await client.callTool({ name: 'wiki_code_read', arguments: { corpus: 'audit-dsh', archive: '71', module: 'M01', from_line: 1, to_line: 2 } });
    assert.equal(failed.isError, true);
    assert.equal(failed.structuredContent.error.code, 'WIKI_ERROR');
    assert.equal(textOf(failed).includes(TOKEN), false);
  } finally {
    await client.close();
  }
});
