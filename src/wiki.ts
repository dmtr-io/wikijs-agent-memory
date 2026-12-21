/** GraphQL-клиент Wiki.js только для чтения: list, singleByPath, single + батчевые алиасы. Мутирующих запросов нет. */
import fs from 'node:fs';
import path from 'node:path';
import type { ServerConfig } from './config.js';
import { redact, resolveToken, TokenError } from './token.js';
import { normalizePath, searchFullPages, splitTerms, type FullPage, type PageMeta, type SearchOutcome } from './text.js';

export class WikiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WikiError';
  }
}

export class WikiGraphQLError extends WikiError {
  readonly raw: string;
  constructor(message: string, raw: string) {
    super(message);
    this.name = 'WikiGraphQLError';
    this.raw = raw;
  }
}

/** Машинное хранилище холодного кода не попадает в неограниченный кэш и полный поиск обычных страниц. */
const CODE_STORAGE_ROOT = 'Память/Код';

function isCodeStoragePath(pagePath: string): boolean {
  const clean = normalizePath(pagePath);
  return clean === CODE_STORAGE_ROOT || clean.startsWith(`${CODE_STORAGE_ROOT}/`);
}

interface RawTag { tag?: string | null }
interface RawPage {
  id: number;
  path: string;
  title?: string | null;
  description?: string | null;
  locale?: string | null;
  isPublished?: boolean | null;
  updatedAt?: string | null;
  content?: string | null;
  tags?: Array<RawTag | string> | null;
}

const PAGE_FIELDS = 'id path title description locale isPublished updatedAt content tags { tag }';
const SINGLE_BY_PATH_QUERY = `query($path: String!, $locale: String!) { pages { singleByPath(path: $path, locale: $locale) { ${PAGE_FIELDS} } } }`;
const SINGLE_QUERY = `query($id: Int!) { pages { single(id: $id) { ${PAGE_FIELDS} } } }`;

function friendlyGraphQLMessage(raw: string): string {
  if (/forbidden|unauthorized|not authorized|access denied/iu.test(raw)) {
    return 'Wiki.js отклонила запрос: нет доступа. Проверьте токен и его права.';
  }
  return raw;
}

function isNotFound(error: unknown): boolean {
  return error instanceof WikiGraphQLError && /does not exist|not found|PageNotFound/iu.test(error.raw);
}

/** Ошибки, после которых повторять запрос по одной странице бессмысленно. */
function isFatalReadError(error: unknown): boolean {
  return error instanceof TokenError
    || (error instanceof WikiError && /нет доступа|Токен Wiki\.js не прочитан/iu.test(error.message));
}

function tagNames(tags: RawPage['tags']): string[] {
  if (!Array.isArray(tags)) return [];
  const names: string[] = [];
  for (const item of tags) {
    if (typeof item === 'string') {
      if (item.trim() !== '') names.push(item.trim());
    } else if (item !== null && typeof item === 'object' && typeof item.tag === 'string' && item.tag.trim() !== '') {
      names.push(item.tag.trim());
    }
  }
  return names;
}

function toMeta(raw: RawPage, fallbackLocale: string): PageMeta {
  return {
    id: raw.id,
    path: raw.path,
    title: raw.title ?? '',
    description: raw.description ?? '',
    locale: raw.locale ?? fallbackLocale,
    isPublished: raw.isPublished !== false,
    updatedAt: raw.updatedAt ?? '',
    tags: tagNames(raw.tags),
  };
}

function toFull(raw: RawPage, fallbackLocale: string): FullPage {
  return { ...toMeta(raw, fallbackLocale), content: raw.content ?? '' };
}

export interface SearchOptions {
  readonly limit?: number;
  /** Сколько лучших совпадений пропустить: для постраничной выдачи. */
  readonly offset?: number;
  readonly root?: string;
  /** Локаль страниц; по умолчанию — локаль сервера из WIKIJS_LOCALE. */
  readonly locale?: string;
}

export interface SearchResponse extends SearchOutcome {
  /** Сколько страниц просмотрено. */
  readonly scanned: number;
  /** Сколько страниц не удалось прочитать (они пропущены). */
  readonly failed: number;
  /** Всего страниц в выбранной области до фильтра по опубликованности. */
  readonly scopeCount: number;
}

export interface HistoryVersion {
  readonly versionId: number;
  readonly versionDate: string;
  readonly authorId: number;
  readonly authorName: string;
  readonly actionType: string;
}

export interface PageHistory {
  readonly total: number;
  readonly trail: readonly HistoryVersion[];
}

export interface PageVersionInfo {
  readonly versionId: number;
  readonly pageId: number;
  readonly action: string;
  readonly authorId: string;
  readonly authorName: string;
  readonly content: string;
  readonly createdAt: string;
  readonly versionDate: string;
  readonly description: string;
  readonly editor: string;
  readonly path: string;
  readonly title: string;
}

export interface PageWriteInput {
  readonly path: string;
  readonly locale: string;
  readonly title: string;
  readonly content: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly isPublished: boolean;
}

export interface PageUpdateInput extends PageWriteInput {
  readonly id: number;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<Array<{ ok: true; value: R } | { ok: false; error: unknown }>> {
  const outcomes = new Array<{ ok: true; value: R } | { ok: false; error: unknown }>(items.length);
  let next = 0;
  const run = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        outcomes[index] = { ok: true, value: await worker(items[index]) };
      } catch (error) {
        outcomes[index] = { ok: false, error };
      }
    }
  };
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => run());
  await Promise.all(workers);
  return outcomes;
}

function chunked<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
}

export interface WikiClientOptions {
  readonly config: ServerConfig;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

interface DiskIndexPage {
  readonly id: number;
  readonly updatedAt: string;
  readonly content: string;
}

interface DiskIndex {
  readonly version: 1;
  readonly endpoint: string;
  readonly locale: string;
  readonly savedAt: number;
  readonly pages: readonly DiskIndexPage[];
}

interface CachedContent {
  readonly updatedAt: string;
  readonly content: string;
  readonly fetchedAt: number;
}

interface LocaleState {
  metaCache: { at: number; pages: PageMeta[] } | undefined;
  readonly contentCache: Map<number, CachedContent>;
  warmTask: Promise<void> | undefined;
  indexDirty: boolean;
  readonly indexFile: string | undefined;
}

export class WikiClient {
  private readonly config: ServerConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly states = new Map<string, LocaleState>();

  constructor(options: WikiClientOptions) {
    this.config = options.config;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.stateFor(this.config.locale);
  }

  get locale(): string {
    return this.config.locale;
  }

  /** Состояние кэша и индекса для локали; создаётся при первом обращении. */
  private stateFor(locale: string): LocaleState {
    const existing = this.states.get(locale);
    if (existing !== undefined) return existing;
    const state: LocaleState = {
      metaCache: undefined,
      contentCache: new Map<number, CachedContent>(),
      warmTask: undefined,
      indexDirty: false,
      indexFile: this.indexFileFor(locale),
    };
    this.states.set(locale, state);
    this.loadIndex(state, locale);
    return state;
  }

  /** Для локали по умолчанию — config.indexFile, для остальных — соседний файл с суффиксом локали. */
  private indexFileFor(locale: string): string | undefined {
    const base = this.config.indexFile;
    if (base === undefined) return undefined;
    if (locale === this.config.locale) return base;
    const parsed = path.parse(base);
    const safe = locale.replace(/[^A-Za-z0-9_-]/gu, '_');
    return path.join(parsed.dir, `${parsed.name}-${safe}${parsed.ext}`);
  }

  private listQuery(): string {
    // Wiki.js отдаёт усечённую выдачу при orderBy с limit; без limit возвращает все страницы, лимит применяем сами.
    return `query($locale: String!) { pages { list(locale: $locale, orderBy: PATH) { id path title description locale isPublished updatedAt tags } } }`;
  }

  private tokenSource(): { tokenFromEnv: string | undefined; tokenFile: string } {
    return { tokenFromEnv: this.config.tokenFromEnv, tokenFile: this.config.tokenFile };
  }

  private async gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    // Токен читается на каждый запрос: ротация файла или env подхватывается без перезапуска сервера.
    const token = resolveToken(this.tokenSource());
    let response: Response;
    try {
      response = await this.fetchImpl(this.config.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      const aborted = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      const reason = aborted ? `таймаут ${this.config.timeoutMs} мс` : (error instanceof Error ? error.message : String(error));
      throw new WikiError(redact(`Wiki.js недоступна (${this.config.endpoint}): ${reason}`, token));
    }

    let body: string;
    try {
      body = await response.text();
    } catch (error) {
      throw new WikiError(redact(`Ответ Wiki.js не дочитан: ${error instanceof Error ? error.message : String(error)}`, token));
    }
    if (!response.ok) {
      const reason = response.status === 401 || response.status === 403
        ? `нет доступа (HTTP ${response.status}); проверьте токен и его права`
        : `HTTP ${response.status}`;
      throw new WikiError(redact(`Wiki.js ответила: ${reason}.`, token));
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new WikiError('Wiki.js вернула ответ не в формате JSON.');
    }
    const record = parsed as { errors?: Array<{ message?: unknown }>; data?: T };
    if (Array.isArray(record.errors) && record.errors.length > 0) {
      const raw = redact(
        record.errors.map((item) => (typeof item?.message === 'string' ? item.message : '')).filter(Boolean).join('; ')
          || 'неизвестная ошибка GraphQL',
        token,
      );
      throw new WikiGraphQLError(friendlyGraphQLMessage(raw), raw);
    }
    if (record.data === undefined || record.data === null) {
      throw new WikiError('Wiki.js вернула пустой ответ.');
    }
    return record.data;
  }

  private cachePage(state: LocaleState, page: FullPage, updatedAt?: string): void {
    if (isCodeStoragePath(page.path)) return;
    state.contentCache.set(page.id, {
      updatedAt: updatedAt ?? page.updatedAt,
      content: page.content,
      fetchedAt: this.now(),
    });
    state.indexDirty = true;
  }

  /** Поднять тексты прошлого запуска: свежесть всё равно сверяется с updatedAt из listPages. */
  private loadIndex(state: LocaleState, locale: string): void {
    const file = state.indexFile;
    if (file === undefined) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<DiskIndex>;
      if (parsed.version !== 1 || parsed.endpoint !== this.config.endpoint || parsed.locale !== locale || !Array.isArray(parsed.pages)) return;
      for (const item of parsed.pages) {
        if (item === null || typeof item !== 'object') continue;
        if (!Number.isInteger(item.id) || typeof item.updatedAt !== 'string' || item.updatedAt === '' || typeof item.content !== 'string') continue;
        state.contentCache.set(item.id, { updatedAt: item.updatedAt, content: item.content, fetchedAt: 0 });
      }
    } catch {
      // Файла нет или он повреждён — просто стартуем с холодного кэша.
    }
  }

  /** Сохранить актуальные тексты на диск атомарно; ошибки записи не должны ломать поиск. */
  private saveIndex(state: LocaleState, locale: string): void {
    const file = state.indexFile;
    if (file === undefined || !state.indexDirty || state.metaCache === undefined) return;
    const pages: DiskIndexPage[] = [];
    for (const meta of state.metaCache.pages) {
      if (!meta.isPublished) continue;
      const cached = state.contentCache.get(meta.id);
      if (cached !== undefined && cached.updatedAt === meta.updatedAt && meta.updatedAt !== '') {
        pages.push({ id: meta.id, updatedAt: meta.updatedAt, content: cached.content });
      }
    }
    const payload: DiskIndex = { version: 1, endpoint: this.config.endpoint, locale, savedAt: this.now(), pages };
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, file);
      state.indexDirty = false;
    } catch (error) {
      if (this.config.debug) console.error(`[wikijs-agent-memory] индекс не сохранён: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private isFresh(state: LocaleState, meta: PageMeta): boolean {
    const cached = state.contentCache.get(meta.id);
    return cached !== undefined && cached.updatedAt === meta.updatedAt;
  }

  async listPages(locale: string = this.config.locale): Promise<readonly PageMeta[]> {
    const state = this.stateFor(locale);
    const now = this.now();
    if (state.metaCache !== undefined && now - state.metaCache.at < this.config.cacheTtlMs) return state.metaCache.pages;
    const data = await this.gql<{ pages?: { list?: RawPage[] | null } }>(this.listQuery(), { locale });
    const raw = data.pages?.list ?? [];
    const pages = raw.map((item) => toMeta(item, locale)).slice(0, this.config.listLimit);
    state.metaCache = { at: this.now(), pages };
    return pages;
  }

  async readByPath(pathInput: string, locale: string = this.config.locale): Promise<FullPage | null> {
    const path = normalizePath(pathInput);
    if (path === '') throw new WikiError('Пустой путь страницы.');
    const state = this.stateFor(locale);
    let data: { pages?: { singleByPath?: RawPage | null } };
    try {
      data = await this.gql<{ pages?: { singleByPath?: RawPage | null } }>(SINGLE_BY_PATH_QUERY, { path, locale });
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    const raw = data.pages?.singleByPath;
    if (raw === null || raw === undefined) return null;
    const page = toFull(raw, locale);
    this.cachePage(state, page);
    return page;
  }

  async readById(id: number, locale: string = this.config.locale): Promise<FullPage | null> {
    if (!Number.isInteger(id) || id <= 0) throw new WikiError('id страницы должен быть положительным целым числом.');
    const state = this.stateFor(locale);
    let data: { pages?: { single?: RawPage | null } };
    try {
      data = await this.gql<{ pages?: { single?: RawPage | null } }>(SINGLE_QUERY, { id });
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    const raw = data.pages?.single;
    if (raw === null || raw === undefined) return null;
    const page = toFull(raw, locale);
    this.cachePage(state, page);
    return page;
  }

  /**
   * Прочитать страницу по точному пути без записи в общий contentCache и дисковый индекс.
   * Нужен специализированным read-only инструментам со своим ограниченным кэшем:
   * код и карточки знаний не должны попадать в неограниченный кэш обычного поиска.
   */
  async readPathUncached(pathInput: string, locale: string = this.config.locale): Promise<FullPage | null> {
    const path = normalizePath(pathInput);
    if (path === '') throw new WikiError('Пустой путь страницы.');
    let data: { pages?: { singleByPath?: RawPage | null } };
    try {
      data = await this.gql<{ pages?: { singleByPath?: RawPage | null } }>(SINGLE_BY_PATH_QUERY, { path, locale });
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    const raw = data.pages?.singleByPath;
    if (raw === null || raw === undefined) return null;
    return toFull(raw, locale);
  }

  private async readChunk(ids: readonly number[], locale: string): Promise<Map<number, FullPage>> {
    const aliases = ids.map((id) => `p${id}: single(id:${id}) { ${PAGE_FIELDS} }`).join(' ');
    const data = await this.gql<{ pages?: Record<string, RawPage | null> }>(`query { pages { ${aliases} } }`, {});
    const found = new Map<number, FullPage>();
    for (const id of ids) {
      const raw = data.pages?.[`p${id}`];
      if (raw !== null && raw !== undefined) found.set(id, toFull(raw, locale));
    }
    return found;
  }

  /**
   * Читает много страниц пачками: один GraphQL-запрос на батч (алиасы `p<id>: single`).
   * Если батч не прошёл, страницы добираются по одной — но только при не-фатальной ошибке.
   */
  async readMany(ids: readonly number[], locale: string = this.config.locale): Promise<Map<number, FullPage>> {
    const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
    const result = new Map<number, FullPage>();
    if (unique.length === 0) return result;
    const chunks = chunked(unique, this.config.batchSize);
    const outcomes = await mapWithConcurrency(chunks, 3, (chunk) => this.readChunk(chunk, locale));
    for (let index = 0; index < outcomes.length; index += 1) {
      const outcome = outcomes[index];
      const chunk = chunks[index];
      if (outcome === undefined || chunk === undefined) continue;
      if (outcome.ok) {
        for (const [id, page] of outcome.value) result.set(id, page);
        continue;
      }
      if (isFatalReadError(outcome.error)) throw outcome.error;
      for (const id of chunk) {
        try {
          const page = await this.readById(id, locale);
          if (page !== null) result.set(id, page);
        } catch (error) {
          if (isFatalReadError(error)) throw error;
        }
      }
    }
    return result;
  }

  /** Прогрев поискового кэша локали: список страниц + тексты всех опубликованных. */
  warm(locale: string = this.config.locale): Promise<void> {
    const state = this.stateFor(locale);
    if (state.warmTask !== undefined) return state.warmTask;
    state.warmTask = this.doWarm(state, locale).catch((error: unknown) => {
      state.warmTask = undefined;
      throw error;
    });
    return state.warmTask;
  }

  private async doWarm(state: LocaleState, locale: string): Promise<void> {
    const pages = await this.listPages(locale);
    const missing = pages.filter((page) => page.isPublished && !isCodeStoragePath(page.path) && !this.isFresh(state, page));
    if (missing.length === 0) return;
    const fetched = await this.readMany(missing.map((page) => page.id), locale);
    for (const meta of missing) {
      const page = fetched.get(meta.id);
      if (page !== undefined) this.cachePage(state, page, meta.updatedAt);
    }
    this.saveIndex(state, locale);
  }

  /** Тексты для набора страниц локали из кэша или с вики; ошибка чтения отдельных страниц не фатальна. */
  private async loadFull(state: LocaleState, scope: readonly PageMeta[], locale: string): Promise<{ full: FullPage[]; failed: number; lastError: unknown }> {
    if (state.warmTask !== undefined) {
      try {
        await state.warmTask;
      } catch {
        // Ошибку прогрева покажет собственный запрос ниже; отсутствие доступа всплывёт там же.
      }
    }
    const missing = scope.filter((page) => !this.isFresh(state, page));
    let lastError: unknown;
    if (missing.length > 0) {
      try {
        const fetched = await this.readMany(missing.map((page) => page.id), locale);
        for (const meta of missing) {
          const page = fetched.get(meta.id);
          if (page !== undefined) this.cachePage(state, page, meta.updatedAt);
        }
        this.saveIndex(state, locale);
      } catch (error) {
        lastError = error;
        if (isFatalReadError(error)) throw error;
      }
    }

    const full: FullPage[] = [];
    let failed = 0;
    for (const meta of scope) {
      const cached = state.contentCache.get(meta.id);
      if (cached !== undefined && cached.updatedAt === meta.updatedAt) full.push({ ...meta, content: cached.content });
      else failed += 1;
    }
    if (scope.length > 0 && full.length === 0 && failed > 0) {
      throw lastError instanceof Error ? lastError : new WikiError('Не удалось прочитать ни одной страницы для поиска.');
    }
    return { full, failed, lastError };
  }

  /** Все опубликованные страницы локали с текстами: нужны для поиска, ссылок, связей и аудита. */
  async fullPublished(locale: string = this.config.locale): Promise<{ pages: FullPage[]; failed: number; scopeCount: number }> {
    const state = this.stateFor(locale);
    const all = await this.listPages(locale);
    const scope = all.filter((page) => page.isPublished && !isCodeStoragePath(page.path));
    const { full, failed } = await this.loadFull(state, scope, locale);
    return { pages: full, failed, scopeCount: scope.length };
  }

  /** Проверка доступности вики в обход кэша: один свежий запрос списка страниц локали. */
  async ping(locale: string = this.config.locale): Promise<{ latencyMs: number; pages: number; published: number }> {
    const state = this.stateFor(locale);
    const started = this.now();
    const data = await this.gql<{ pages?: { list?: RawPage[] | null } }>(this.listQuery(), { locale });
    const latencyMs = this.now() - started;
    const raw = data.pages?.list ?? [];
    const pages = raw.map((item) => toMeta(item, locale));
    state.metaCache = { at: this.now(), pages: pages.slice(0, this.config.listLimit) };
    return { latencyMs, pages: pages.length, published: pages.filter((page) => page.isPublished).length };
  }

  /** Состояние кэша и индекса локали для диагностики: без секретов и без сетевых запросов. */
  diagnostics(locale: string = this.config.locale): { metaCached: boolean; metaAgeMs: number | null; contentEntries: number; warmDone: boolean; indexFile: string | null } {
    const state = this.stateFor(locale);
    return {
      metaCached: state.metaCache !== undefined,
      metaAgeMs: state.metaCache === undefined ? null : Math.max(0, this.now() - state.metaCache.at),
      contentEntries: state.contentCache.size,
      warmDone: state.warmTask !== undefined,
      indexFile: state.indexFile ?? null,
    };
  }

  /** Сохранённые версии страницы по данным Wiki.js (траверс от новых к старым); page — номер страницы с 0. */
  async history(id: number, options: { page?: number; limit?: number } = {}): Promise<PageHistory> {
    if (!Number.isInteger(id) || id <= 0) throw new WikiError('id страницы должен быть положительным целым числом.');
    const offsetPage = Math.max(0, Math.trunc(options.page ?? 0));
    const offsetSize = Math.min(Math.max(Math.trunc(options.limit ?? 20), 1), 50);
    const query = 'query($id: Int!, $offsetPage: Int!, $offsetSize: Int!) { pages { history(id: $id, offsetPage: $offsetPage, offsetSize: $offsetSize) '
      + '{ total trail { versionId versionDate authorId authorName actionType } } } }';
    let data: { pages?: { history?: { total?: number | null; trail?: Array<Record<string, unknown>> | null } | null } };
    try {
      data = await this.gql<typeof data>(query, { id, offsetPage, offsetSize });
    } catch (error) {
      if (isNotFound(error)) return { total: 0, trail: [] };
      throw error;
    }
    const history = data.pages?.history;
    const trail: HistoryVersion[] = (history?.trail ?? []).map((item) => ({
      versionId: Number(item.versionId ?? 0),
      versionDate: String(item.versionDate ?? ''),
      authorId: Number(item.authorId ?? 0),
      authorName: String(item.authorName ?? ''),
      actionType: String(item.actionType ?? ''),
    }));
    return { total: Number(history?.total ?? trail.length), trail };
  }

  /** Текст и метаданные сохранённой версии страницы; null — версия не найдена. */
  async version(pageId: number, versionId: number): Promise<PageVersionInfo | null> {
    if (!Number.isInteger(pageId) || pageId <= 0) throw new WikiError('id страницы должен быть положительным целым числом.');
    if (!Number.isInteger(versionId) || versionId <= 0) throw new WikiError('versionId должен быть положительным целым числом.');
    const query = 'query($pageId: Int!, $versionId: Int!) { pages { version(pageId: $pageId, versionId: $versionId) '
      + '{ action authorId authorName content createdAt versionDate description editor isPublished locale pageId path tags title versionId } } }';
    let data: { pages?: { version?: Record<string, unknown> | null } };
    try {
      data = await this.gql<typeof data>(query, { pageId, versionId });
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    const raw = data.pages?.version;
    if (raw === null || raw === undefined) return null;
    return {
      versionId: Number(raw.versionId ?? versionId),
      pageId: Number(raw.pageId ?? pageId),
      action: String(raw.action ?? ''),
      authorId: String(raw.authorId ?? ''),
      authorName: String(raw.authorName ?? ''),
      content: String(raw.content ?? ''),
      createdAt: String(raw.createdAt ?? ''),
      versionDate: String(raw.versionDate ?? ''),
      description: String(raw.description ?? ''),
      editor: String(raw.editor ?? ''),
      path: String(raw.path ?? ''),
      title: String(raw.title ?? ''),
    };
  }

  /** Сбросить кэш локали после изменения страницы на вики. */
  invalidate(locale: string, pageId?: number): void {
    const state = this.stateFor(locale);
    state.metaCache = undefined;
    if (pageId !== undefined) state.contentCache.delete(pageId);
  }

  /** Создать страницу через pages.create. Возвращает id созданной страницы. */
  async createPage(input: PageWriteInput): Promise<number> {
    const query = 'mutation($content: String!, $description: String!, $editor: String!, $isPublished: Boolean!, $isPrivate: Boolean!, $locale: String!, $path: String!, $tags: [String]!, $title: String!) '
      + '{ pages { create(content: $content, description: $description, editor: $editor, isPublished: $isPublished, isPrivate: $isPrivate, locale: $locale, path: $path, tags: $tags, title: $title) '
      + '{ responseResult { succeeded errorCode message } page { id } } } }';
    const data = await this.gql<{ pages?: { create?: { responseResult?: { succeeded?: boolean | null; errorCode?: number | null; message?: string | null } | null; page?: { id?: number | null } | null } | null } }>(query, {
      content: input.content,
      description: input.description,
      editor: 'markdown',
      isPublished: input.isPublished,
      isPrivate: false,
      locale: input.locale,
      path: input.path,
      tags: [...input.tags],
      title: input.title,
    });
    const created = data.pages?.create;
    const result = created?.responseResult;
    if (result?.succeeded !== true) {
      const code = result?.errorCode !== undefined && result?.errorCode !== null ? ` (код ${result.errorCode})` : '';
      throw new WikiError(`Wiki.js не создала страницу «${input.path}»: ${result?.message ?? 'неизвестная ошибка'}${code}`);
    }
    const id = Number(created?.page?.id ?? 0);
    if (!Number.isInteger(id) || id <= 0) throw new WikiError('Wiki.js сообщила об успехе, но не вернула id созданной страницы.');
    this.invalidate(input.locale, id);
    return id;
  }

  /** Обновить страницу через pages.update (путь и локаль страницы не меняются). */
  async updatePage(input: PageUpdateInput): Promise<void> {
    const query = 'mutation($id: Int!, $content: String!, $description: String!, $editor: String!, $isPublished: Boolean!, $isPrivate: Boolean!, $locale: String!, $path: String!, $tags: [String]!, $title: String!) '
      + '{ pages { update(id: $id, content: $content, description: $description, editor: $editor, isPublished: $isPublished, isPrivate: $isPrivate, locale: $locale, path: $path, tags: $tags, title: $title) '
      + '{ responseResult { succeeded errorCode message } } } }';
    const data = await this.gql<{ pages?: { update?: { responseResult?: { succeeded?: boolean | null; errorCode?: number | null; message?: string | null } | null } | null } }>(query, {
      id: input.id,
      content: input.content,
      description: input.description,
      editor: 'markdown',
      isPublished: input.isPublished,
      isPrivate: false,
      locale: input.locale,
      path: input.path,
      tags: [...input.tags],
      title: input.title,
    });
    const result = data.pages?.update?.responseResult;
    if (result?.succeeded !== true) {
      const code = result?.errorCode !== undefined && result?.errorCode !== null ? ` (код ${result.errorCode})` : '';
      throw new WikiError(`Wiki.js не сохранила страницу «${input.path}»: ${result?.message ?? 'неизвестная ошибка'}${code}`);
    }
    this.invalidate(input.locale, input.id);
  }

  /** Переместить страницу или переименовать её путь через pages.move. Заголовок не меняется. */
  async movePage(id: number, destinationPath: string, destinationLocale: string, sourceLocale?: string): Promise<void> {
    if (!Number.isInteger(id) || id <= 0) throw new WikiError('id страницы должен быть положительным целым числом.');
    const query = 'mutation($id: Int!, $destinationPath: String!, $destinationLocale: String!) '
      + '{ pages { move(id: $id, destinationPath: $destinationPath, destinationLocale: $destinationLocale) '
      + '{ responseResult { succeeded errorCode message } } } }';
    const data = await this.gql<{ pages?: { move?: { responseResult?: { succeeded?: boolean | null; errorCode?: number | null; message?: string | null } | null } | null } | null }>(query, {
      id,
      destinationPath,
      destinationLocale,
    });
    const result = data.pages?.move?.responseResult;
    if (result?.succeeded !== true) {
      const code = result?.errorCode !== undefined && result?.errorCode !== null ? ` (код ${result.errorCode})` : '';
      throw new WikiError(`Wiki.js не переместила страницу «${destinationPath}»: ${result?.message ?? 'неизвестная ошибка'}${code}`);
    }
    if (sourceLocale !== undefined) this.invalidate(sourceLocale, id);
    this.invalidate(destinationLocale, id);
  }

  /** Удалить страницу через pages.delete. Восстановление — только из резервной копии, сделанной до вызова. */
  async deletePage(id: number, locale?: string): Promise<void> {
    if (!Number.isInteger(id) || id <= 0) throw new WikiError('id страницы должен быть положительным целым числом.');
    const query = 'mutation($id: Int!) { pages { delete(id: $id) { responseResult { succeeded errorCode message } } } }';
    const data = await this.gql<{ pages?: { delete?: { responseResult?: { succeeded?: boolean | null; errorCode?: number | null; message?: string | null } | null } | null } | null }>(query, { id });
    const result = data.pages?.delete?.responseResult;
    if (result?.succeeded !== true) {
      const code = result?.errorCode !== undefined && result?.errorCode !== null ? ` (код ${result.errorCode})` : '';
      throw new WikiError(`Wiki.js не удалила страницу id ${id}: ${result?.message ?? 'неизвестная ошибка'}${code}`);
    }
    if (locale !== undefined) this.invalidate(locale, id);
  }

  /** Поиск по метаданным и тексту страниц выбранной локали. Только опубликованные страницы. */
  async search(query: string, options: SearchOptions = {}): Promise<SearchResponse> {
    if (splitTerms(query).length === 0) throw new WikiError('Пустой поисковый запрос.');
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? 10), 1), 30);
    const offset = Math.max(0, Math.trunc(options.offset ?? 0));
    const root = normalizePath(options.root ?? '');
    const locale = options.locale ?? this.config.locale;
    const state = this.stateFor(locale);
    const all = await this.listPages(locale);
    const scope = all.filter((page) => page.isPublished
      && !isCodeStoragePath(page.path)
      && (root === '' || page.path === root || page.path.startsWith(`${root}/`)));
    const { full, failed } = await this.loadFull(state, scope, locale);
    const outcome = searchFullPages(full, query, limit, offset);
    return { ...outcome, scanned: full.length, failed, scopeCount: scope.length };
  }
}
