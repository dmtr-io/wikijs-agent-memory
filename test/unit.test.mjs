import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { normalizeEndpoint, loadConfig, DEFAULT_ENDPOINT, DEFAULT_TOKEN_FILE } from '../dist/config.js';
import { resolveToken, redact, TokenError } from '../dist/token.js';
import {
  searchFullPages, formatTree, formatPageText, normalizePath, pluralRu, splitTerms, stemTerm, extractSection, listHeadings,
  selectRecentPages, collectTags, pagesWithTag, extractLinks, relatedPages, auditPages, buildUnifiedDiff,
} from '../dist/text.js';
import { parseTaskPage, serializeTask, taskSlug } from '../dist/tasks.js';
import {
  parseKnowledgePage, parseKnowledgeQuery, searchKnowledgeCards, extractRelatedLinks, knowledgePathForId, normalizeKnowledgeText,
} from '../dist/knowledge.js';
import { extractCodeStructured, normalizeCodeManifest, CODE_SCHEMA } from '../dist/code.js';
import crypto from 'node:crypto';

test('pluralRu: формы числительного для страниц', () => {
  const word = (n) => pluralRu(n, 'страница', 'страницы', 'страниц');
  assert.equal(word(0), 'страниц');
  assert.equal(word(1), 'страница');
  assert.equal(word(2), 'страницы');
  assert.equal(word(4), 'страницы');
  assert.equal(word(5), 'страниц');
  assert.equal(word(11), 'страниц');
  assert.equal(word(21), 'страница');
  assert.equal(word(44), 'страницы');
  assert.equal(word(100), 'страниц');
  assert.equal(word(111), 'страниц');
  assert.equal(word(101), 'страница');
});

const pages = [
  {
    id: 1, path: 'Пример/Работа/Индекс', title: 'Демо-раздел: примеры и заметки', description: 'Оглавление раздела',
    locale: 'ru', isPublished: true, updatedAt: '2026-12-08T12:34:27.473Z', tags: ['работа', 'индекс'],
    content: '# Демо-раздел\n\nЗдесь лежат шпаргалки. Бэкап описан в отдельной странице.',
  },
  {
    id: 2, path: 'Пример/Работа/Шпаргалка_Бэкап', title: 'Шпаргалка: бэкап и восстановление PostgreSQL для Wiki.js', description: 'Как забэкапить',
    locale: 'ru', isPublished: true, updatedAt: '2026-12-08T12:32:30.430Z', tags: ['postgresql', 'wikijs', 'backup'],
    content: '# Бэкап\n\npg_dumpall сохраняет все базы. Проверьте восстановление.',
  },
  {
    id: 3, path: 'Пример/Софт/1С/FAQ', title: 'Полезные ссылки по 1С', description: '',
    locale: 'ru', isPublished: true, updatedAt: '2026-03-20T06:00:28.053Z', tags: ['1с'],
    content: '# Ссылки\n\nИндексирование и оптимизация запросов.',
  },
  {
    id: 4, path: 'Пример/Черновик', title: 'Черновик бэкапа', description: '',
    locale: 'ru', isPublished: true, updatedAt: '2026-01-01T00:00:00.000Z', tags: [],
    content: 'черновик',
  },
];

test('normalizeEndpoint принимает полный адрес и базовый URL', () => {
  assert.equal(normalizeEndpoint('http://wiki.example.test/graphql'), 'http://wiki.example.test/graphql');
  assert.equal(normalizeEndpoint('http://wiki.example.test/graphql/'), 'http://wiki.example.test/graphql');
  assert.equal(normalizeEndpoint('http://wiki.example.test/'), 'http://wiki.example.test/graphql');
  assert.equal(normalizeEndpoint('https://example.test/wiki'), 'https://example.test/wiki/graphql');
  assert.equal(normalizeEndpoint(' http://wiki.example.test/graphql?x=1#y '), 'http://wiki.example.test/graphql');
  assert.throws(() => normalizeEndpoint('ftp://example.test'), /http/);
  assert.throws(() => normalizeEndpoint('не адрес'), /WIKIJS_URL/);
});

test('loadConfig: значения по умолчанию и разбор окружения', () => {
  const defaults = loadConfig({});
  assert.equal(defaults.endpoint, DEFAULT_ENDPOINT);
  assert.equal(defaults.locale, 'ru');
  assert.equal(defaults.tokenFromEnv, undefined);
  assert.equal(defaults.tokenFile, DEFAULT_TOKEN_FILE);
  assert.equal(DEFAULT_ENDPOINT, 'http://localhost:3000/graphql');
  assert.equal(DEFAULT_TOKEN_FILE, path.join(os.homedir(), '.wikijs-agent-memory', 'token'));
  assert.equal(path.basename(path.dirname(DEFAULT_TOKEN_FILE)), '.wikijs-agent-memory');

  const custom = loadConfig({
    WIKIJS_URL: 'https://wiki.internal/base/',
    WIKIJS_LOCALE: 'en',
    WIKIJS_TOKEN: '  dummy-env-value  ',
    WIKIJS_TOKEN_FILE: path.join(os.tmpdir(), 'x.token'),
    WIKIJS_TIMEOUT_MS: '5000',
    WIKIJS_CACHE_TTL_MS: '-1',
    WIKIJS_DEBUG: '1',
  });
  assert.equal(custom.endpoint, 'https://wiki.internal/base/graphql');
  assert.equal(custom.locale, 'en');
  assert.equal(custom.tokenFromEnv, 'dummy-env-value');
  assert.equal(path.basename(custom.tokenFile), 'x.token');
  assert.equal(custom.timeoutMs, 5000);
  assert.equal(custom.cacheTtlMs, 30000);
  assert.equal(custom.debug, true);

  assert.equal(loadConfig({ WIKIJS_INDEX_FILE: 'off' }).indexFile, undefined);
  assert.equal(loadConfig({ WIKIJS_INDEX_FILE: '0' }).indexFile, undefined);
  const customIndex = loadConfig({ WIKIJS_INDEX_FILE: path.join(os.tmpdir(), 'wiki-index.json') });
  assert.equal(path.basename(customIndex.indexFile), 'wiki-index.json');
  const cacheDir = path.resolve('cache-test');
  const cacheEnv = process.platform === 'win32' ? { LOCALAPPDATA: cacheDir } : { XDG_CACHE_HOME: cacheDir };
  const byDefault = loadConfig(cacheEnv);
  assert.ok(byDefault.indexFile.startsWith(path.join(cacheDir, 'wikijs-agent-memory')));
  assert.match(byDefault.indexFile, /index-[0-9a-f]{16}\.json$/);
  const otherLocale = loadConfig({ ...cacheEnv, WIKIJS_LOCALE: 'en' });
  assert.notEqual(otherLocale.indexFile, byDefault.indexFile);
  assert.equal(defaults.listLimit, 500);
  assert.equal(loadConfig({ WIKIJS_LIST_LIMIT: '1200' }).listLimit, 1200);
  assert.equal(loadConfig({ WIKIJS_LIST_LIMIT: '-5' }).listLimit, 500);
  assert.equal(loadConfig({ WIKIJS_LIST_LIMIT: '999999' }).listLimit, 50_000);
  assert.equal(defaults.writeEnabled, false);
  assert.deepEqual(defaults.writePrefixes, ['Память']);
  assert.equal(defaults.tasksPrefix, 'Память/Задачи');
  assert.equal(path.basename(defaults.backupDir), 'backups');
  const writable = loadConfig({
    WIKIJS_WRITE: '1', WIKIJS_WRITE_PREFIX: ' Память , Агенты/Заметки ', WIKIJS_TASKS_PREFIX: 'Агенты/Заметки/Задачи',
    WIKIJS_BACKUP_DIR: path.join(os.tmpdir(), 'mcp-backups'),
  });
  assert.equal(writable.writeEnabled, true);
  assert.deepEqual(writable.writePrefixes, ['Память', 'Агенты/Заметки']);
  assert.equal(writable.tasksPrefix, 'Агенты/Заметки/Задачи');
  assert.equal(writable.backupDir, path.resolve(path.join(os.tmpdir(), 'mcp-backups')));
  assert.equal(loadConfig({ WIKIJS_WRITE: '0', WIKIJS_WRITE_PREFIX: 'Память' }).writeEnabled, false);
  assert.throws(() => loadConfig({ WIKIJS_WRITE: '1', WIKIJS_WRITE_PREFIX: 'Память', WIKIJS_TASKS_PREFIX: 'Другое/Задачи' }), /WIKIJS_TASKS_PREFIX/);
  assert.throws(() => loadConfig({ WIKIJS_WRITE: '1', WIKIJS_TASKS_PREFIX: '../Задачи' }), /WIKIJS_TASKS_PREFIX/);
});

test('resolveToken: env важнее файла, файл читается с обрезкой BOM и пробелов', () => {
  const envWins = resolveToken({ tokenFromEnv: 'env-token', tokenFile: 'нет-файла' });
  assert.equal(envWins, 'env-token');

  let asked = '';
  const fromFile = resolveToken({ tokenFromEnv: undefined, tokenFile: 'X' }, (file) => {
    asked = file;
    return '\uFEFF  file-token\r\n';
  });
  assert.equal(fromFile, 'file-token');
  assert.equal(asked, 'X');

  assert.throws(
    () => resolveToken({ tokenFromEnv: undefined, tokenFile: 'Z' }, () => '\uFEFF\n'),
    (error) => error instanceof TokenError && /пуст/.test(error.message),
  );
  assert.throws(
    () => resolveToken({ tokenFromEnv: undefined, tokenFile: 'Z' }, () => { throw Object.assign(new Error('nope'), { code: 'ENOENT' }); }),
    (error) => error instanceof TokenError && /ENOENT|не найден/.test(error.message),
  );
  assert.throws(
    () => resolveToken({ tokenFromEnv: undefined, tokenFile: '\\secret-path\\token' }, (file) => { throw new Error(`denied ${file}`); }),
    (error) => error instanceof TokenError && !/file-token/.test(error.message),
  );
});

test('redact скрывает значение токена', () => {
  assert.equal(redact('Authorization: Bearer abc123 и abc123', 'abc123'), 'Authorization: Bearer [redacted] и [redacted]');
  assert.equal(redact('обычный текст', undefined), 'обычный текст');
});

test('normalizePath и splitTerms', () => {
  assert.equal(normalizePath(' /Пример//Работа/ '), 'Пример/Работа');
  assert.deepEqual(splitTerms('  Бэкап  wiki.js бэкап '), ['бэкап', 'wiki.js']);
  assert.deepEqual(splitTerms('как сделать бэкап Wiki.js'), ['сделать', 'бэкап', 'wiki.js']);
});

test('stemTerm: падежные формы и английское множественное число', () => {
  assert.equal(stemTerm('бэкапа'), 'бэкап');
  assert.equal(stemTerm('бэкапы'), 'бэкап');
  assert.equal(stemTerm('резервного'), stemTerm('резервное'));
  assert.equal(stemTerm('индексирования'), 'индексирован');
  assert.equal(stemTerm('индексирование'), 'индексирован');
  assert.equal(stemTerm('запросов'), stemTerm('запросы'));
  assert.equal(stemTerm('wiki.js'), 'wiki.js');
  assert.equal(stemTerm('issues'), 'issue');
  assert.equal(stemTerm('postgresql'), 'postgresql');
});

test('stemTerm: инфинитивы, причастия и английское множественное число', () => {
  assert.equal(stemTerm('забэкапить'), 'забэкап');
  assert.equal(stemTerm('бэкапить'), 'бэкап');
  assert.equal(stemTerm('восстановить'), 'восстанов');
  assert.equal(stemTerm('резервировать'), 'резерв');
  assert.equal(stemTerm('копировать'), 'коп');
  assert.equal(stemTerm('индексируется'), 'индекс');
  assert.equal(stemTerm('queries'), 'query');
  assert.equal(stemTerm('classes'), 'class');
  assert.equal(stemTerm('boxes'), 'box');
  assert.equal(stemTerm('issues'), 'issue');
});

test('searchFullPages: все слова должны встретиться, заголовок весит больше текста', () => {
  const out = searchFullPages(pages, 'бэкап', 10);
  assert.equal(out.totalMatched, 3);
  assert.equal(out.results[0].path, 'Пример/Работа/Шпаргалка_Бэкап');
  const index = out.results.find((hit) => hit.id === 1);
  assert.ok(index.snippets.some((snippet) => snippet.toLowerCase().includes('бэкап')));
  assert.ok(index.matchedIn.includes('content'));

  const narrow = searchFullPages(pages, 'бэкап postgresql', 10);
  assert.equal(narrow.totalMatched, 1);
  assert.equal(narrow.results[0].id, 2);
  assert.equal(narrow.allTermsMatched, 1);
  assert.equal(narrow.results[0].matchedTerms, 2);

  const natural = searchFullPages(pages, 'kubernetes бэкап', 10);
  assert.equal(natural.allTermsMatched, 0);
  assert.ok(natural.totalMatched >= 1);
  assert.equal(natural.results[0].id, 2);

  const verb = searchFullPages(pages, 'забэкапить wiki.js', 10);
  assert.equal(verb.allTermsMatched, 1);
  assert.equal(verb.results[0].id, 2);

  const none = searchFullPages(pages, 'такого-слова-нет', 10);
  assert.equal(none.totalMatched, 0);
  assert.equal(none.returned, 0);

  const limited = searchFullPages(pages, 'бэкап', 1);
  assert.equal(limited.totalMatched, 3);
  assert.equal(limited.returned, 1);
  assert.equal(limited.offset, 0);

  const second = searchFullPages(pages, 'бэкап', 1, 1);
  assert.equal(second.totalMatched, 3);
  assert.equal(second.returned, 1);
  assert.equal(second.offset, 1);
  assert.notEqual(second.results[0].id, limited.results[0].id);
  const tail = searchFullPages(pages, 'бэкап', 5, 2);
  assert.equal(tail.returned, 1);
  assert.equal(tail.offset, 2);
  const beyond = searchFullPages(pages, 'бэкап', 5, 99);
  assert.equal(beyond.totalMatched, 3);
  assert.equal(beyond.returned, 0);
  assert.equal(beyond.offset, 99);
  assert.deepEqual(beyond.results, []);
  assert.equal(searchFullPages(pages, 'бэкап', 1, -3).offset, 0);
});

test('searchFullPages: ищет без учёта регистра и по кириллице', () => {
  const out = searchFullPages(pages, 'ИНДЕКСИРОВАНИЕ', 10);
  assert.equal(out.totalMatched, 1);
  assert.equal(out.results[0].id, 3);
  const ru = searchFullPages(pages, 'шпаргалки', 10);
  assert.ok(ru.results.some((hit) => hit.id === 1));
});

test('formatTree: иерархия, точные пути и фильтр по разделу', () => {
  const tree = formatTree(pages);
  assert.match(tree, /^Пример\//);
  assert.match(tree, /^  Работа\//m);
  assert.match(tree, /^    Индекс — Демо-раздел: примеры и заметки · Пример\/Работа\/Индекс$/m);
  assert.match(tree, /^  Софт\//m);

  const onlyWork = formatTree(pages, 'Пример/Работа');
  assert.match(onlyWork, /^Пример\/\n  Работа\/\n    Индекс — /);
  assert.match(onlyWork, /Шпаргалка_Бэкап — .* · Пример\/Работа\/Шпаргалка_Бэкап/);
  assert.doesNotMatch(onlyWork, /Софт|Черновик|1С/);
  assert.equal(formatTree(pages, 'Нет/Такого'), '');
  const single = formatTree(pages, 'Пример/Работа/Индекс');
  assert.match(single, /^Индекс — .* · Пример\/Работа\/Индекс$/m);
  assert.equal(single.includes('Шпаргалка_Бэкап'), false);
});

test('formatPageText: заголовок, метаданные и честное обрезание', () => {
  const full = formatPageText(pages[1], 60000);
  assert.equal(full.truncated, false);
  assert.match(full.text, /^# Шпаргалка: бэкап/);
  assert.match(full.text, /path: Пример\/Работа\/Шпаргалка_Бэкап/);
  assert.match(full.text, /updated: 2026-12-08T12:32:30.430Z/);
  assert.match(full.text, /tags: postgresql, wikijs, backup/);
  assert.match(full.text, /pg_dumpall/);

  const cut = formatPageText(pages[1], 10);
  assert.equal(cut.truncated, true);
  assert.equal(cut.totalChars, pages[1].content.length);
  assert.match(cut.text, /текст обрезан: показано 10 из \d+ символов/);
  assert.equal(cut.text.includes('pg_dumpall'), false);
  assert.equal(cut.hasMore, true);
  assert.equal(cut.offset, 0);
  assert.equal(cut.end, 10);
  assert.equal(cut.body, pages[1].content.slice(0, 10));

  const rest = formatPageText(pages[1], 60000, { offset: cut.end });
  assert.equal(rest.offset, 10);
  assert.equal(rest.end, pages[1].content.length);
  assert.equal(rest.hasMore, false);
  assert.equal(rest.truncated, true);
  assert.equal(rest.body, pages[1].content.slice(10));
  assert.match(rest.text, /offset=10/);

  const beyond = formatPageText(pages[1], 50, { offset: pages[1].content.length + 5 });
  assert.equal(beyond.body, '');
  assert.equal(beyond.hasMore, false);
  assert.match(beyond.text, /за концом текста/);
});

const sectioned = {
  id: 20, path: 'Пример/Тест/Разделы', title: 'Разделы', description: '', locale: 'ru', isPublished: true,
  updatedAt: '2026-12-14T00:00:00.000Z', tags: [],
  content: [
    '# Заголовок',
    '',
    'Вступление.',
    '',
    '## Установка',
    '',
    'Ставим пакет.',
    '',
    '### Windows',
    '',
    '```powershell',
    '# не заголовок',
    'npm run setup',
    '```',
    '',
    'Готово.',
    '',
    '## Проверка',
    '',
    'Запускаем тесты.',
  ].join('\n'),
};

test('extractSection: раздел с подразделами, границы по уровню, блоки кода не заголовки', () => {
  const headings = listHeadings(sectioned.content);
  assert.deepEqual(headings.map((h) => h.text), ['Заголовок', 'Установка', 'Windows', 'Проверка']);
  assert.deepEqual(headings.map((h) => h.level), [1, 2, 3, 2]);

  const install = extractSection(sectioned.content, 'установка');
  assert.equal(install.heading, 'Установка');
  assert.equal(install.level, 2);
  assert.match(install.text, /^## Установка/);
  assert.match(install.text, /### Windows/);
  assert.match(install.text, /npm run setup/);
  assert.match(install.text, /Готово\./);
  assert.equal(install.text.includes('## Проверка'), false);
  assert.equal(install.text.includes('# не заголовок'), true);

  const windows = extractSection(sectioned.content, '## Windows');
  assert.match(windows.text, /^### Windows/);
  assert.equal(windows.text.includes('Готово.'), true);
  assert.equal(windows.text.includes('## Проверка'), false);

  const intro = extractSection(sectioned.content, 'ЗАГОЛОВОК');
  assert.equal(intro.text.includes('Вступление.'), true);
  assert.equal(intro.text, sectioned.content.replace(/\s+$/u, ''));

  const byPart = extractSection(sectioned.content, 'провер');
  assert.equal(byPart.heading, 'Проверка');
  assert.equal(byPart.text, '## Проверка\n\nЗапускаем тесты.');
  assert.equal(extractSection(sectioned.content, 'Такого раздела нет'), null);
  assert.equal(extractSection(sectioned.content, '   '), null);
});

test('formatPageText: чтение раздела и окна внутри него', () => {
  const install = extractSection(sectioned.content, 'Установка');
  const full = formatPageText(sectioned, 60000, { section: install });
  assert.equal(full.section, 'Установка');
  assert.equal(full.body, install.text);
  assert.equal(full.bodyLength, install.text.length);
  assert.equal(full.totalChars, sectioned.content.length);
  assert.match(full.text, /section: Установка/);
  assert.equal(full.text.includes('## Проверка'), false);
  assert.equal(full.truncated, false);
  assert.equal(full.hasMore, false);

  const first = formatPageText(sectioned, 20, { section: install });
  assert.equal(first.body, install.text.slice(0, 20));
  assert.equal(first.hasMore, true);
  assert.match(first.text, /offset=20/);
  const next = formatPageText(sectioned, 60000, { section: install, offset: first.end });
  assert.equal(next.body, install.text.slice(20));
  assert.equal(next.hasMore, false);
  assert.equal(next.truncated, true);
});

test('selectRecentPages: свежие сверху, since включительно, root и limit', () => {
  const all = selectRecentPages(pages, { limit: 10 });
  assert.equal(all.total, 4);
  assert.deepEqual(all.pages.map((page) => page.id), [1, 2, 3, 4]);
  const limited = selectRecentPages(pages, { limit: 2 });
  assert.equal(limited.total, 4);
  assert.deepEqual(limited.pages.map((page) => page.id), [1, 2]);
  const since = selectRecentPages(pages, { since: Date.parse('2026-12-01T00:00:00Z') });
  assert.deepEqual(since.pages.map((page) => page.id), [1, 2]);
  assert.equal(selectRecentPages(pages, { since: Date.parse('2026-12-08T12:34:27.473Z') }).total, 1);
  const scoped = selectRecentPages(pages, { root: 'Пример/Работа', limit: 1 });
  assert.equal(scoped.total, 2);
  assert.deepEqual(scoped.pages.map((page) => page.id), [1]);
  const withDraft = [{ ...pages[0], isPublished: false }, pages[1]];
  assert.deepEqual(selectRecentPages(withDraft).pages.map((page) => page.id), [2]);
  assert.equal(selectRecentPages(pages, { limit: 0 }).pages.length, 0);
});

test('collectTags и pagesWithTag: теги опубликованных страниц без учёта регистра', () => {
  const extra = [
    { ...pages[1], id: 10, path: 'A/1', updatedAt: '2026-12-10T00:00:00.000Z', tags: ['Wikijs', 'wikijs', '  '] },
    { ...pages[1], id: 11, path: 'A/2', updatedAt: '2026-12-11T00:00:00.000Z', tags: ['WIKIJS', 'Работа'] },
    { ...pages[1], id: 12, path: 'A/3', updatedAt: '2026-12-09T00:00:00.000Z', tags: ['wikijs'], isPublished: false },
  ];
  const counts = collectTags([...pages, ...extra]);
  const wikijs = counts.find((item) => item.tag.toLowerCase() === 'wikijs');
  assert.equal(wikijs.tag, 'wikijs');
  assert.equal(wikijs.count, 3, 'страница 10 с дублем тега считается один раз, черновик не считается');
  assert.equal(counts.find((item) => item.tag.toLowerCase() === 'работа').count, 2);
  assert.equal(counts.some((item) => item.tag === ''), false);
  assert.deepEqual(collectTags(pages, 'Пример/Работа').map((item) => item.count), [1, 1, 1, 1, 1]);

  assert.deepEqual(pagesWithTag([...pages, ...extra], 'WIKIJS').map((page) => page.id), [11, 10, 2]);
  assert.deepEqual(pagesWithTag([...pages, ...extra], 'РАБОТА').map((page) => page.id), [11, 1]);
  assert.deepEqual(pagesWithTag([...pages, ...extra], 'работа', 'Пример/Работа').map((page) => page.id), [1]);
  assert.deepEqual(pagesWithTag([...pages, ...extra], 'wikijs', 'Пример/Работа').map((page) => page.id), [2]);
  assert.deepEqual(pagesWithTag(pages, ''), []);
});

test('extractLinks: markdown, определения, вики-ссылки, autolinks; код и картинки пропускаются', () => {
  const known = ['Пример/Работа/Индекс', 'Пример/Работа/Шпаргалка_Бэкап', 'Пример/Софт/1С/FAQ'];
  const markdown = [
    '# Ссылки',
    '',
    'Обычная [Индекс полки](Пример/Работа/Индекс) и [с якорем](#раздел).',
    'Относительная [в процентах](/%D0%9F%D1%80%D0%B8%D0%BC%D0%B5%D1%80/Работа/Индекс) — тот же путь.',
    'Внешняя [сайт](https://example.org/docs "подсказка") и почта [письмо](mailto:user@example.org).',
    'Неизвестная [новая](Пример/Новая/Страница).',
    'Картинка ![схема](Пример/Работа/Индекс) не ссылка.',
    'Вики-ссылка [[Пример/Работа/Шпаргалка_Бэкап|Бэкап]] и [[Пример/Софт/1С/FAQ]].',
    'Справочная [ссыл][ref] и [ещё][].',
    '',
    'Автоссылка <https://example.net/page>.',
    '',
    'В строке кода `[пример](Пример/Работа/Индекс)` и `<https://inside.example>` не ссылки.',
    '',
    '```md',
    '[в блоке](Пример/Работа/Индекс)',
    '```',
    '',
    '[ref]: https://example.com/ref "Title"',
    '[ещё]: Пример/Новая/Другая',
  ].join('\n');
  const links = extractLinks(markdown, known);
  assert.deepEqual(links.find((link) => link.text === 'Индекс полки'), {
    target: 'Пример/Работа/Индекс', kind: 'internal', resolvedPath: 'Пример/Работа/Индекс', text: 'Индекс полки',
  });
  const encoded = links.find((link) => link.text === 'в процентах');
  assert.equal(encoded.kind, 'internal');
  assert.equal(encoded.resolvedPath, 'Пример/Работа/Индекс');
  assert.equal(links.some((link) => link.kind === 'anchor' && link.target === '#раздел'), true);
  assert.equal(links.filter((link) => link.kind === 'external').length, 4);
  const site = links.find((link) => link.text === 'сайт');
  assert.equal(site.target, 'https://example.org/docs');
  assert.equal(site.resolvedPath, null);
  assert.equal(links.find((link) => link.target === 'mailto:user@example.org').kind, 'external');
  const unknown = links.find((link) => link.text === 'новая');
  assert.equal(unknown.kind, 'internal');
  assert.equal(unknown.resolvedPath, null);
  assert.equal(links.some((link) => link.text === 'схема'), false, 'картинка не ссылка');
  assert.equal(links.some((link) => link.target.includes('inside.example')), false, 'inline-код не ссылка');
  assert.equal(links.some((link) => link.text === 'пример'), false, 'inline-код не ссылка');
  assert.equal(links.some((link) => link.text === 'в блоке'), false, 'блок кода не ссылка');
  assert.deepEqual(links.find((link) => link.text === 'Бэкап'), {
    target: 'Пример/Работа/Шпаргалка_Бэкап', kind: 'internal', resolvedPath: 'Пример/Работа/Шпаргалка_Бэкап', text: 'Бэкап',
  });
  assert.equal(links.find((link) => link.text === 'Пример/Софт/1С/FAQ').resolvedPath, 'Пример/Софт/1С/FAQ');
  assert.equal(links.find((link) => link.text === 'ссыл').target, 'https://example.com/ref');
  assert.deepEqual(links.filter((link) => link.target === 'Пример/Новая/Страница').map((link) => link.text), ['новая'], 'повтор той же цели схлопывается');
  assert.deepEqual(links.find((link) => link.target === 'Пример/Новая/Другая'), {
    target: 'Пример/Новая/Другая', kind: 'internal', resolvedPath: null, text: 'ещё',
  });
  assert.equal(links.find((link) => link.target === 'https://example.net/page').kind, 'external');
  assert.deepEqual(extractLinks('# Пусто\n\nНет ссылок, только `[код](x)`.', known), []);
});

test('searchFullPages: точная фраза, OR и исключение', () => {
  const phrasePages = [
    { ...pages[1], id: 201, path: 'П/A', title: 'Фраза рядом', content: 'Здесь резервное копирование базы данных.' },
    { ...pages[1], id: 202, path: 'П/B', title: 'Фраза врозь', content: 'Резервное слово, а копирование отдельно.' },
    { ...pages[1], id: 203, path: 'П/C', title: 'Только резервное', content: 'Резервное место.' },
  ];
  const phrase = searchFullPages(phrasePages, '"резервное копирование"', 10);
  assert.equal(phrase.totalMatched, 1);
  assert.deepEqual(phrase.results.map((hit) => hit.id), [201]);
  assert.deepEqual(phrase.terms, ['резервное копирование']);
  assert.match(phrase.results[0].snippets.join(' '), /резервное копирование/);
  const words = searchFullPages(phrasePages, 'резервное копирование', 10);
  assert.equal(words.allTermsMatched, 2);
  assert.deepEqual(words.results.map((hit) => hit.id).sort(), [201, 202]);
  const punctuation = searchFullPages([
    { ...pages[1], id: 204, path: 'П/D', title: 'Пунктуация', content: 'Резервное, копирование — вот что это.' },
  ], '"резервное копирование"', 10);
  assert.equal(punctuation.totalMatched, 1, 'между словами фразы допустима пунктуация');
  const insideWord = searchFullPages([
    { ...pages[1], id: 205, path: 'П/E', title: 'Слово', content: 'Резервное копированиея не то.' },
  ], '"резервное копирование"', 10);
  assert.equal(insideWord.totalMatched, 0, 'фраза не совпадает внутри слова');

  const all = searchFullPages(pages, 'бэкап OR индексирование', 10);
  assert.equal(all.totalMatched, 4);
  assert.equal(all.allTermsMatched, 4);
  assert.deepEqual(all.terms, ['бэкап', 'индексирование']);
  assert.equal(all.results.some((hit) => hit.id === 3), true);
  const pipe = searchFullPages(pages, 'бэкап | kubernetes', 10);
  assert.equal(pipe.totalMatched, 3);
  assert.equal(pipe.allTermsMatched, 3);

  const excluded = searchFullPages(pages, 'бэкап -postgresql', 10);
  assert.deepEqual(excluded.results.map((hit) => hit.id).sort(), [1, 4]);
  assert.equal(excluded.totalMatched, 2);
  const excludedPhrase = searchFullPages(pages, 'бэкап -"отдельной странице"', 10);
  assert.deepEqual(excludedPhrase.results.map((hit) => hit.id).sort(), [2, 4]);
  assert.equal(searchFullPages(pages, 'бэкап -"нет такой фразы"', 10).totalMatched, 3);
});

test('searchFullPages: фильтры tag: и path:, выдача только по фильтру', () => {
  const byTag = searchFullPages(pages, 'tag:wikijs', 10);
  assert.equal(byTag.totalMatched, 1);
  assert.equal(byTag.allTermsMatched, 1);
  assert.deepEqual(byTag.results.map((hit) => hit.id), [2]);
  assert.equal(byTag.results[0].matchedIn.includes('filter'), true);
  assert.deepEqual(byTag.terms, []);

  const withWord = searchFullPages(pages, 'tag:РАБОТА бэкап', 10);
  assert.deepEqual(withWord.results.map((hit) => hit.id), [1]);
  assert.deepEqual(withWord.terms, ['бэкап']);

  const byPath = searchFullPages(pages, 'path:Пример/Работа бэкап', 10);
  assert.deepEqual(byPath.results.map((hit) => hit.id).sort(), [1, 2]);
  assert.equal(byPath.totalMatched, 2);
  assert.equal(searchFullPages(pages, 'tag:нет-такого-тега бэкап', 10).totalMatched, 0);
  assert.equal(searchFullPages(pages, 'tag:нет-такого-тега', 10).totalMatched, 0);
  assert.equal(searchFullPages(pages, 'path:Пример/Черновик', 10).totalMatched, 1);
  assert.equal(searchFullPages(pages, 'OR', 10).totalMatched, 0);
});

test('searchFullPages: BM25 ставит совпадение в заголовке выше повторений в тексте', () => {
  const ranked = [
    { ...pages[1], id: 301, path: 'Р/A', title: 'Квантовый термин', content: 'Обычный текст без повторов.' },
    { ...pages[1], id: 302, path: 'Р/B', title: 'Другая страница', content: 'Термин термин термин термин термин и ещё текст для длины.' },
  ];
  const out = searchFullPages(ranked, 'термин', 10);
  assert.equal(out.totalMatched, 2);
  assert.equal(out.results[0].id, 301);
  assert.equal(out.results[0].matchedIn.includes('title'), true);
  assert.equal(out.results[1].matchedIn.includes('content'), true);
  assert.ok(out.results[0].score > out.results[1].score);
});

test('searchFullPages: подсказки при опечатке и запасной поиск по синонимам', () => {
  const typo = searchFullPages(pages, 'индексировпние', 10);
  assert.equal(typo.totalMatched, 0);
  assert.deepEqual(typo.results, []);
  assert.ok(typo.suggestions.includes('индексирование'), `подсказки: ${typo.suggestions.join(', ')}`);
  assert.ok(typo.suggestions.length <= 5);
  const normal = searchFullPages(pages, 'бэкап', 10);
  assert.deepEqual(normal.suggestions, []);
  assert.deepEqual(normal.synonymsUsed, []);

  const backupOnly = [
    { ...pages[1], id: 401, path: 'С/A', title: 'Резервные копии', description: '', content: 'Как сделать backup базы данных.', tags: [] },
  ];
  const fallback = searchFullPages(backupOnly, 'бэкап', 10);
  assert.equal(fallback.totalMatched, 1);
  assert.equal(fallback.results[0].id, 401);
  assert.deepEqual(fallback.synonymsUsed, ['бэкап → backup', 'бэкап → резервное копирование', 'бэкап → резервная копия']);
  assert.ok(fallback.terms.includes('бэкап'));
  assert.ok(fallback.terms.includes('backup'));
  assert.ok(Array.isArray(fallback.results[0].snippets));
  const inflected = searchFullPages(backupOnly, 'бэкапы', 10);
  assert.equal(inflected.totalMatched, 1, 'синонимы ищутся и по основе слова: бэкапы → бэкап → backup');
  assert.ok(inflected.synonymsUsed.length >= 3);
  const verb = searchFullPages([{ ...pages[1], id: 402, path: 'С/B', title: 'Копии', content: 'Резервирование данных.', description: '', tags: [] }], 'резервировать', 10);
  assert.equal(verb.totalMatched, 1, 'стемминг сближает резервировать и резервирование');
});

test('listHeadings: уровни, номера строк с 1 и смещения; оглавление в тексте', () => {
  const headings = listHeadings(sectioned.content);
  assert.deepEqual(headings.map((heading) => [heading.level, heading.text]), [[1, 'Заголовок'], [2, 'Установка'], [3, 'Windows'], [2, 'Проверка']]);
  const lines = sectioned.content.split('\n');
  for (const heading of headings) {
    assert.ok((lines[heading.line - 1] ?? '').includes(heading.text));
    assert.equal(sectioned.content.slice(heading.offset).startsWith(`${'#'.repeat(heading.level)} ${heading.text}`), true);
  }
  const install = headings[1];
  assert.equal(install.line, lines.indexOf('## Установка') + 1);
  assert.equal(install.offset, sectioned.content.indexOf('## Установка'));

  const plain = formatPageText(sectioned, 60000);
  assert.equal(plain.text.includes('Оглавление:'), false);
  const withOutline = formatPageText(sectioned, 60000, { outline: true });
  assert.equal(withOutline.body, sectioned.content);
  assert.match(withOutline.text, /Оглавление:\n- Заголовок \(уровень 1, строка 1, offset 0\)/);
  assert.ok(withOutline.text.includes(`  - Установка (уровень 2, строка ${install.line}, offset ${install.offset})`));
  assert.ok(withOutline.text.includes(`    - Windows (уровень 3, строка ${headings[2].line}, offset ${headings[2].offset})`));
  assert.ok(withOutline.text.indexOf('Оглавление:') < withOutline.text.indexOf('## Установка'));
});

test('relatedPages: ссылки в обе стороны, общие теги, раздел и лимит', () => {
  const target = {
    ...sectioned, id: 500, path: 'Пример/Работа/Цель', title: 'Цель', tags: ['Работа', 'общий'],
    content: 'См. [Кандидат](Пример/Работа/Кандидат) и [внешний](https://example.org).',
  };
  const pages = [
    target,
    { ...sectioned, id: 501, path: 'Пример/Работа/Кандидат', title: 'Кандидат', tags: ['работа'], content: 'Просто текст.', updatedAt: '2026-12-01T00:00:00.000Z' },
    { ...sectioned, id: 502, path: 'Пример/Работа/Ссылающийся', title: 'Ссылающийся', tags: ['Общий', 'Работа'], content: 'Вернуться к [Цели](Пример/Работа/Цель).', updatedAt: '2026-12-02T00:00:00.000Z' },
    { ...sectioned, id: 503, path: 'Пример/Другое/Тег', title: 'Тег', tags: ['работа'], content: 'Нет ссылок.' },
    { ...sectioned, id: 504, path: 'Пример/Другое/Сосед', title: 'Сосед', tags: [], content: 'Нет ссылок.' },
    { ...sectioned, id: 505, path: 'Пример/Работа/Сосед', title: 'Сосед по разделу', tags: [], content: 'Нет ссылок.' },
    { ...sectioned, id: 506, path: 'Пример/Работа/Черновик', title: 'Черновик', tags: ['работа'], content: 'См. [Цель](Пример/Работа/Цель).', isPublished: false },
  ];
  const related = relatedPages(target, pages, 10);
  assert.deepEqual(related.map((item) => item.page.id), [502, 501, 503, 505]);
  const byId = new Map(related.map((item) => [item.page.id, item]));
  assert.equal(byId.get(502).score, 18);
  assert.equal(byId.get(502).outgoing, false);
  assert.equal(byId.get(502).incoming, true);
  assert.equal(byId.get(502).sameSection, true);
  assert.deepEqual(byId.get(502).sharedTags, ['Общий', 'Работа']);
  assert.deepEqual(byId.get(502).reasons, ['эта страница ссылается на текущую', 'общие теги: Общий, Работа', 'тот же раздел']);
  assert.equal(byId.get(501).score, 15);
  assert.equal(byId.get(501).outgoing, true);
  assert.equal(byId.get(501).incoming, false);
  assert.deepEqual(byId.get(501).reasons, ['текущая страница ссылается на эту', 'общие теги: работа', 'тот же раздел']);
  assert.equal(byId.get(503).score, 3);
  assert.deepEqual(byId.get(503).reasons, ['общие теги: работа']);
  assert.equal(byId.get(505).score, 2);
  assert.deepEqual(byId.get(505).reasons, ['тот же раздел']);
  assert.equal(byId.has(504), false);
  assert.equal(related.some((item) => item.page.id === 500 || item.page.id === 506), false);
  assert.deepEqual(relatedPages(target, pages, 2).map((item) => item.page.id), [502, 501]);
  assert.deepEqual(relatedPages(target, [target], 10), []);
});

test('auditPages: битые ссылки, сироты, теги, устаревшие, пустые и дубли заголовков', () => {
  const base = { description: '', locale: 'ru', isPublished: true };
  const auditFixture = [
    {
      ...base, id: 601, path: 'Раздел/Центр', title: 'Центр', tags: ['общее'], updatedAt: '2026-12-10T00:00:00.000Z',
      content: '# Центр\n\nСм. [Лист](Раздел/Лист), [Битая](Раздел/Нет_Такой), [Черновик](Раздел/Черновик), [Себя](Раздел/Центр), [Якорь](#раздел), [Внешняя](https://example.org).',
    },
    { ...base, id: 602, path: 'Раздел/Лист', title: 'Лист', tags: ['a', 'b'], updatedAt: '2026-12-11T00:00:00.000Z', content: '# Лист\n\nОбратно на [Центр](Раздел/Центр).' },
    { ...base, id: 603, path: 'Раздел/Одиночка', title: 'Одиночка', tags: [], updatedAt: '2025-01-01T00:00:00.000Z', content: '# Одиночка\n\nБез ссылок.' },
    { ...base, id: 604, path: 'Раздел/Пустая', title: 'Центр', tags: [], updatedAt: '', content: '   ' },
    { ...base, id: 605, path: 'Другой/Внешний', title: 'Внешний', tags: ['x'], updatedAt: '2026-12-01T00:00:00.000Z', content: 'Ссылка на [Лист](Раздел/Лист).' },
    { ...base, id: 606, path: 'Раздел/Черновик', title: 'Черновик', tags: ['c'], updatedAt: '2026-12-01T00:00:00.000Z', isPublished: false, content: 'Скрыт.' },
  ];
  const nowMs = Date.parse('2026-12-14T00:00:00.000Z');
  const report = auditPages(auditFixture, { nowMs, staleDays: 90 });
  assert.equal(report.scanned, 5);
  assert.equal(report.knownPages, 5);
  assert.deepEqual(report.brokenLinks.map((item) => [item.from.id, item.target, item.text]), [
    [601, 'Раздел/Нет_Такой', 'Битая'], [601, 'Раздел/Черновик', 'Черновик'],
  ], 'ссылка на себя, якорь, внешняя и код не считаются битыми; ссылка на черновик — битая');
  assert.deepEqual(report.orphans.map((page) => page.id), [605, 603, 604], 'Центр и Лист связаны; на Внешний, Одиночку и Пустую никто не ссылается');
  assert.deepEqual(report.untagged.map((page) => page.id), [603, 604]);
  assert.deepEqual(report.stale.map((page) => page.id), [604, 603], 'неизвестная дата — раньше всех, затем самая старая');
  assert.deepEqual(report.empty.map((page) => page.id), [604]);
  assert.equal(report.duplicateTitles.length, 1);
  assert.equal(report.duplicateTitles[0].title, 'Центр');
  assert.deepEqual(report.duplicateTitles[0].pages.map((page) => page.id).sort((a, b) => a - b), [601, 604]);
  assert.equal(report.orphans.some((page) => page.id === 606), false, 'черновик вне аудита');

  const onlyOther = auditPages(auditFixture, { nowMs, staleDays: 90, root: 'Другой' });
  assert.equal(onlyOther.scanned, 1);
  assert.deepEqual(onlyOther.brokenLinks, []);
  assert.deepEqual(onlyOther.orphans.map((page) => page.id), [605]);
  assert.deepEqual(onlyOther.duplicateTitles, []);

  const fresh = auditPages(auditFixture, { nowMs, staleDays: 3650 });
  assert.deepEqual(fresh.stale.map((page) => page.id), [604], 'при большом пороге устарела только страница без даты');
});

test('buildUnifiedDiff: добавленные, удалённые и неизменённые строки, контекст и обрезка', () => {
  const before = ['# Заголовок', '', 'Строка один.', 'Строка два.', 'Строка три.', 'Строка четыре.', 'Хвост.'].join('\n');
  const after = ['# Заголовок', '', 'Строка один.', 'Строка два изменена.', 'Строка три.', 'Строка четыре.', 'Хвост.', 'Новая строка.'].join('\n');
  const diff = buildUnifiedDiff(before, after, { context: 1, maxLines: 200 });
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 1);
  assert.equal(diff.unchanged, 6);
  assert.equal(diff.truncated, false);
  assert.match(diff.patch, /^@@ -\d+,\d+ \+\d+,\d+ @@/m);
  assert.match(diff.patch, /^-Строка два\.$/m);
  assert.match(diff.patch, /^\+Строка два изменена\.$/m);
  assert.match(diff.patch, /^\+Новая строка\.$/m);
  assert.ok(diff.patch.includes(' Строка один.'), 'строка рядом с изменением попадает в контекст');
  assert.ok(diff.patch.includes(' Строка три.'), 'соседняя строка после изменения тоже в контексте');
  assert.equal(diff.patch.includes(' Строка четыре.'), false, 'контекст ограничен одной строкой');
  assert.equal(diff.totalLines, diff.patch.split('\n').length);

  assert.deepEqual({ ...buildUnifiedDiff(before, before) }, { patch: '', added: 0, removed: 0, unchanged: 7, truncated: false, totalLines: 0 });
  assert.deepEqual({ ...buildUnifiedDiff('', '') }, { patch: '', added: 0, removed: 0, unchanged: 0, truncated: false, totalLines: 0 });

  const truncated = buildUnifiedDiff(before, after, { context: 2, maxLines: 3 });
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.added, 2);
  assert.equal(truncated.removed, 1);
  assert.ok(truncated.totalLines > 3);
  assert.match(truncated.patch, /показаны первые 3 строки из \d+/);
  assert.equal(truncated.patch.split('\n').length, 4, 'три строки патча плюс пометка об обрезке');

  const inserted = buildUnifiedDiff('', 'одна строка');
  assert.equal(inserted.added, 1);
  assert.equal(inserted.removed, 0);
  assert.equal(inserted.patch, '@@ -0,0 +1,1 @@\n+одна строка');
  const removed = buildUnifiedDiff('одна строка', '');
  assert.equal(removed.removed, 1);
  assert.equal(removed.patch, '@@ -1,1 +0,0 @@\n-одна строка');
  const crlf = buildUnifiedDiff('a\r\nb\r\n', 'a\nb\nc\n');
  assert.equal(crlf.added, 1);
  assert.equal(crlf.removed, 0);
});

test('parseTaskPage/serializeTask/taskSlug: front matter задач памяти', () => {
  assert.equal(taskSlug('Проверить бэкап Wiki.js!'), 'проверить-бэкап-wiki-js');
  assert.equal(taskSlug('!!!'), 'task');
  const task = {
    id: 'проверить-бэкап', title: 'Проверить "бэкап" Wiki.js', status: 'todo', priority: 'high', owner: '', lease_until: '',
    created: '2026-12-14T15:00:00.000Z', updated: '2026-12-14T15:00:00.000Z', depends_on: ['a', 'b'],
    links: ['Пример/Работа/Индекс', 'https://example.org'], body: 'Сделать [проверку](Пример/Работа/Индекс).\n\nВторая строка.',
  };
  const content = serializeTask(task);
  assert.match(content, /^---\nid: "проверить-бэкап"\n/);
  assert.match(content, /depends_on: \["a","b"\]/);
  assert.match(content, /\n---\n\n# Проверить "бэкап" Wiki\.js\n\nСделать /);
  const page = { ...sectioned, id: 1, path: 'Память/Задачи/проверить-бэкап', title: task.title, content };
  const parsed = parseTaskPage(page, 'Память/Задачи');
  assert.deepEqual({ ...parsed }, { ...task, path: page.path });
  assert.equal(parseTaskPage(page, 'Другое/Задачи'), null, 'чужая страница вне пространства задач не разбирается');
  assert.equal(parseTaskPage({ ...page, content: content.replace('"todo"', '"неизвестно"') }, 'Память/Задачи'), null);
  assert.equal(parseTaskPage({ ...page, content: '# Без front matter' }, 'Память/Задачи'), null);
  const minimal = parseTaskPage({ ...page, content: '---\nstatus: blocked\ntitle: "Без id"\n---\n# Заголовок\n\nТело' }, 'Память/Задачи');
  assert.equal(minimal.id, 'проверить-бэкап');
  assert.equal(minimal.title, 'Без id');
  assert.equal(minimal.priority, 'normal');
  assert.equal(minimal.status, 'blocked');
  assert.equal(minimal.body, 'Тело');
  const withSubheading = parseTaskPage({ ...page, content: serializeTask({ ...task, body: '## Подзаголовок\n\n- пункт' }) }, 'Память/Задачи');
  assert.equal(withSubheading.body, '## Подзаголовок\n\n- пункт');
  assert.equal(serializeTask({ ...parsed }), content, 'сериализация после разбора даёт тот же документ');
  assert.equal(serializeTask({ ...task, body: '' }).endsWith('# Проверить "бэкап" Wiki.js\n'), true);
});

const cardPage = (slug, domain, fields, body = '# [Навык] Тест\n\n## Суть\n\nТело карточки.') => ({
  id: 101, path: `Память/Рецепты/${domain}/${slug}`, title: 'Тестовая карточка', description: '', locale: 'ru',
  isPublished: true, updatedAt: '2026-12-20T10:00:00.000Z', tags: ['рецепт', 'bsl', 'verified', domain],
  content: `---\n${fields}\n---\n\n${body}`,
});

test('knowledge-card/v1: разбор front matter, id/domain/пути, массивов и ошибок', () => {
  const page = cardPage('transactional-document-chain', 'data',
    'schema: knowledge-card/v1\nid: data.transactional-document-chain\ntitle: "Атомарная цепочка: документы"\nkind: навык\nstatus: verified\ndomain: data\nsummary: Одна транзакция объединяет несколько документов.\naliases: ["цепочка документов", "атомарное проведение"]',
    '# [Навык] Цепочка\n\n## Суть\n\nОдна транзакция. Ёлка и елка.');
  const parsed = parseKnowledgePage(page);
  assert.equal(parsed.kind, 'card');
  assert.equal(parsed.card.id, 'data.transactional-document-chain');
  assert.equal(parsed.card.title, 'Атомарная цепочка: документы');
  assert.equal(parsed.card.kind, 'навык');
  assert.equal(parsed.card.status, 'verified');
  assert.deepEqual(parsed.card.aliases, ['цепочка документов', 'атомарное проведение']);
  assert.match(parsed.card.body, /^# \[Навык\] Цепочка/);
  assert.equal(parsed.card.norm.body.includes('елка и елка'), true);
  assert.equal(knowledgePathForId('data.transactional-document-chain'), 'Память/Рецепты/data/transactional-document-chain');
  assert.equal(knowledgePathForId('не-id'), null);

  const blockArray = parseKnowledgePage(cardPage('block-array', 'data',
    "schema: knowledge-card/v1\nid: data.block-array\ntitle: 'Одинарные кавычки'\nkind: паттерн\nstatus: draft\ndomain: data\nsummary: Кратко\naliases:\n  - 'первый'\n  - второй"));
  assert.equal(blockArray.kind, 'card');
  assert.deepEqual(blockArray.card.aliases, ['первый', 'второй']);

  const unknown = parseKnowledgePage(cardPage('future', 'data',
    'schema: knowledge-card/v2\nid: data.future\ntitle: Будущее\nkind: навык\nstatus: verified\ndomain: data\nsummary: s\naliases: []'));
  assert.equal(unknown.kind, 'skipped');
  assert.equal(unknown.code, 'UNKNOWN_SCHEMA');

  const noSchema = parseKnowledgePage(cardPage('service', 'data', 'id: data.service\ntitle: Служебная'));
  assert.equal(noSchema.kind, 'skipped');
  assert.equal(noSchema.code, 'NO_SCHEMA');

  const malformed = parseKnowledgePage({ ...page, content: '---\nid: data.broken\n  - без ключа\n---\n# Карточка' });
  assert.equal(malformed.kind, 'invalid');
  assert.equal(malformed.code, 'MALFORMED_YAML');
  assert.equal(JSON.stringify(malformed).includes('без ключа'), false, 'сообщение диагностики не пересказывает содержимое');

  const mismatch = parseKnowledgePage(cardPage('wrong-slug', 'data',
    'schema: knowledge-card/v1\nid: data.other\ntitle: Тест\nkind: навык\nstatus: verified\ndomain: data\nsummary: s\naliases: []'));
  assert.equal(mismatch.kind, 'invalid');
  assert.equal(mismatch.code, 'INVALID_CARD');

  const badKind = parseKnowledgePage(cardPage('bad-kind', 'data',
    'schema: knowledge-card/v1\nid: data.bad-kind\ntitle: Тест\nkind: заметка\nstatus: verified\ndomain: data\nsummary: s\naliases: []'));
  assert.equal(badKind.kind, 'invalid');

  const service = parseKnowledgePage({ ...page, path: 'Память/Рецепты/Индекс', content: '# Индекс' });
  assert.equal(service.kind, 'skipped');
  assert.equal(service.code, 'NOT_CARD_PATH');
});

test('knowledge-card/v1: поиск по метаданным/алиасам/телу, фильтры, регистр, ё/е и ранжирование', () => {
  const make = (slug, domain, kind, status, title, summary, aliases, body, updatedAt = '2026-12-20T10:00:00.000Z') => {
    const parsed = parseKnowledgePage({
      ...cardPage(slug, domain,
        `schema: knowledge-card/v1\nid: ${domain}.${slug}\ntitle: ${JSON.stringify(title)}\nkind: ${kind}\nstatus: ${status}\ndomain: ${domain}\nsummary: ${JSON.stringify(summary)}\naliases: ${JSON.stringify(aliases)}`, body),
      updatedAt,
    });
    assert.equal(parsed.kind, 'card');
    return parsed.card;
  };
  const cards = [
    make('transactional-document-chain', 'data', 'навык', 'verified', 'Атомарно создать и провести цепочку документов',
      'Одна транзакция объединяет несколько взаимосвязанных документов.', ['цепочка документов', 'атомарное проведение'],
      '# [Навык] Цепочка\n\n## Суть\n\nОдна транзакция объединяет реализацию, счёт-фактуру и приобретение.'),
    make('document-tabular-section-fill-workflow', 'data', 'навык', 'draft', 'Заполнение табличной части из выбора',
      'Заполнить строки документа из формы выбора и остатков.', ['заполнить тч', 'остатки'],
      '# [Навык] Табличная часть\n\n## Когда применять\n\nКогда есть форма выбора. Транзакция не нужна.'),
    make('privileged-mode', 'security', 'антипример', 'legacy-caution', 'Широкий привилегированный режим',
      'Опасный антипример с глобальным привилегированным режимом.', ['привилегированный режим'],
      '# [Антипример] Привилегии\n\n## Суть\n\nНе включайте привилегированный режим глобально. Транзакция не спасёт.'),
    make('deprecated-old', 'data', 'решение', 'deprecated', 'Старое решение',
      'Устаревшее решение для сравнения.', [], '# [Решение] Старое\n\nТранзакция и документы устарели.'),
  ];
  const query = (text) => parseKnowledgeQuery(text);
  const search = (text, filters = {}, limit = 10, offset = 0) => searchKnowledgeCards(cards, query(text), filters, limit, offset);

  const exact = search('transactional-document-chain');
  assert.equal(exact.hits[0].card.id, 'data.transactional-document-chain');
  assert.equal(search('цепочка документов').hits[0].card.id, 'data.transactional-document-chain', 'совпадение в алиасе');
  assert.equal(search('АТОМАРНОЕ ПРОВЕДЕНИЕ').hits[0].card.id, 'data.transactional-document-chain', 'регистр не важен');
  assert.equal(search('елка').totalMatched, 0);
  assert.equal(search('ёлка').totalMatched, 0);

  const all = search('транзакция');
  assert.ok(all.totalMatched >= 3);
  assert.equal(all.hits[0].card.status, 'verified', 'verified выше legacy-caution/draft при близком совпадении');

  const phrase = search('"атомарное проведение"');
  assert.equal(phrase.totalMatched, 1);
  assert.equal(phrase.hits[0].card.id, 'data.transactional-document-chain');

  const filteredStatus = search('', { statuses: ['verified'] });
  assert.deepEqual(filteredStatus.hits.map((hit) => hit.card.id), ['data.transactional-document-chain']);
  const filteredDomain = search('транзакция', { domains: ['data'] });
  assert.ok(filteredDomain.hits.every((hit) => hit.card.domain === 'data'));
  const filteredKind = search('транзакция', { kinds: ['антипример'] });
  assert.deepEqual(filteredKind.hits.map((hit) => hit.card.id), ['security.privileged-mode']);
  const filteredMulti = search('документы', { statuses: ['verified', 'deprecated'] });
  assert.equal(filteredMulti.totalMatched, 2);
  const paged = search('документы', {}, 1, 1);
  assert.equal(paged.hits.length, 1);
  assert.equal(paged.totalMatched, 3);
  assert.equal(search('совсем-несуществующий-термин').totalMatched, 0);
  assert.equal(normalizeKnowledgeText('Ёжик'), 'ежик');
});

test('knowledge-card/v1: ссылки связанных и альтернатив', () => {
  const body = [
    '# [Навык] Карточка', '',
    '## Связанные', '- [Другая карточка](data.other-card) — подробнее',
    '- Память/Рецепты/security/privileged-mode', '- missing.card', '- https://example.org/not-card',
    '- [[U_FAKE12345]]', '- повтор data.other-card', '',
    '## Альтернативы', '1. [[security/anti-pattern]]',
    '2. data.legacy-card', '', '## Другое', '- data.not-related', '',
  ].join('\n');
  const links = extractRelatedLinks(body);
  assert.deepEqual(links.map((item) => `${item.relation}:${item.target}`), [
    'related:data.other-card',
    'related:Память/Рецепты/security/privileged-mode',
    'related:missing.card',
    'alternative:data.legacy-card',
  ]);
});

test('source-shard/v1: JSON/YAML манифест, выбор архива из манифеста версии и ошибки схемы', () => {
  const lines = ['Первая строка', 'Вторая строка', 'Третья строка'];
  const shardHash = crypto.createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex');
  const yaml = [
    '# [Манифест] demo',
    '',
    '```yaml',
    'schema: source-shard/v1',
    'corpus: demo',
    'version: 2026-12-20',
    'archive: "7"',
    'object:',
    '  kind: externalDataProcessor',
    '  name: "Демо-обработка"',
    'modules:',
    '  - id: M01',
    '    role: object',
    '    relativePath: Ext/ObjectModule.bsl',
    '    lineCount: 3',
    '    sha256: "' + 'a'.repeat(64) + '"',
    '    shards:',
    '      - id: Шард-001',
    '        path: Память/Код/demo/2026-12-20/7/M01/Шард-001',
    '        startLine: 1',
    '        endLine: 3',
    '        sha256: "' + shardHash + '"',
    '    symbols:',
    '      - name: ДемоМетод',
    '        kind: процедура',
    '        startLine: 1',
    '        endLine: 3',
    '        aliases: ["демо пример"]',
    '      - name: ЭкспортнаяФункция',
    '        kind: функция',
    '        async: true',
    '        export: true',
    '        startLine: 2',
    '        endLine: 3',
    '```',
  ].join('\n');
  const raw = extractCodeStructured(yaml, 'Память/Код/demo/2026-12-20/7/Манифест');
  assert.equal(raw.schema, CODE_SCHEMA);
  const manifest = normalizeCodeManifest(raw, {
    corpus: 'demo', version: '2026-12-20', archive: '7',
    path: 'Память/Код/demo/2026-12-20/7/Манифест', updatedAt: '2026-12-20T12:00:00.000Z',
  });
  assert.equal(manifest.objectName, 'Демо-обработка');
  assert.equal(manifest.modules.length, 1);
  assert.equal(manifest.modules[0].id, 'M01');
  assert.equal(manifest.modules[0].lineCount, 3);
  assert.equal(manifest.modules[0].shards[0].sha256, shardHash);
  assert.deepEqual(manifest.modules[0].symbols.map((symbol) => [symbol.name, symbol.kind, symbol.async, symbol.export]), [
    ['ДемоМетод', 'procedure', false, false],
    ['ЭкспортнаяФункция', 'function', true, true],
  ]);
  assert.equal(manifest.modules[0].symbols[0].parts.length, 1);
  assert.equal(manifest.modules[0].symbols[0].parts[0].shardPath, 'Память/Код/demo/2026-12-20/7/M01/Шард-001');

  const versionRaw = extractCodeStructured([
    '```json wiki-code-manifest',
    JSON.stringify({
      schema: 'source-shard/v1', corpus: 'demo', version: '2026-12-20',
      archives: [{ code: '7', modules: [{ id: 'M01', lineCount: 0, shards: [], symbols: [] }] }],
    }),
    '```',
  ].join('\n'), 'Память/Код/demo/2026-12-20/Манифест');
  const selected = normalizeCodeManifest(versionRaw, {
    corpus: 'demo', version: '2026-12-20', archive: '7',
    path: 'Память/Код/demo/2026-12-20/Манифест', updatedAt: '2026-12-20T12:00:00.000Z',
  });
  assert.equal(selected.modules[0].id, 'M01');

  assert.throws(
    () => extractCodeStructured('```json\n{"schema":"source-shard/v2"}\n```', 'Память/Код/demo/2026-12-20/7/Манифест'),
    (error) => error?.code === 'SCHEMA_UNSUPPORTED',
  );
  assert.throws(
    () => extractCodeStructured('# Просто инструкция без блока', 'Память/Код/Индекс'),
    (error) => error?.code === 'MALFORMED_PAGE',
  );
});
