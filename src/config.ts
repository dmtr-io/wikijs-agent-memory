/** Настройки сервера из окружения. Здесь нет секретов: только путь к файлу токена. */
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVER_NAME = 'wikijs-agent-memory';
export const SERVER_VERSION = '2.2.0';

/** GraphQL-адрес Wiki.js по умолчанию; переопределяется WIKIJS_URL. */
export const DEFAULT_ENDPOINT = 'http://localhost:3000/graphql';
export const DEFAULT_LOCALE = 'ru';
export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_CACHE_TTL_MS = 30_000;
export const DEFAULT_BATCH_SIZE = 16;
export const DEFAULT_PREFETCH = true;
export const LIST_LIMIT = 500;
export const DEFAULT_WRITE_PREFIX = 'Память';
export const DEFAULT_TASKS_SUBPREFIX = 'Задачи';
export const DEFAULT_HTTP_HOST = '127.0.0.1';
export const DEFAULT_HTTP_PORT = 8790;

/** Файлы токенов по умолчанию лежат вне репозитория, в домашнем каталоге пользователя. */
export const DEFAULT_CONFIG_DIR = path.join(os.homedir(), '.wikijs-agent-memory');
export const DEFAULT_TOKEN_FILE = path.join(DEFAULT_CONFIG_DIR, 'token');
/** Отдельный Bearer-токен для HTTP-транспорта MCP. */
export const DEFAULT_HTTP_TOKEN_FILE = path.join(DEFAULT_CONFIG_DIR, 'http-token');

export interface ServerConfig {
  readonly endpoint: string;
  readonly locale: string;
  readonly timeoutMs: number;
  readonly cacheTtlMs: number;
  /** Сколько страниц запрашивать одним GraphQL-запросом (1–50). */
  readonly batchSize: number;
  /** Лимит pages.list: сколько страниц вики запрашивать за раз (WIKIJS_LIST_LIMIT, по умолчанию 500). */
  readonly listLimit: number;
  /** Прогревать ли поисковый кэш сразу после старта MCP-сервера. */
  readonly prefetch: boolean;
  /** Файл персистентного индекса (список и тексты страниц); undefined — не сохранять. */
  readonly indexFile: string | undefined;
  /** Значение WIKIJS_TOKEN, если оно задано (например, DSH подставил его из credentials). */
  readonly tokenFromEnv: string | undefined;
  readonly tokenFile: string;
  readonly debug: boolean;
  /** Включён ли opt-in режим записи (WIKIJS_WRITE=1). Без него сервер только читает. */
  readonly writeEnabled: boolean;
  /** Разрешённые пространства имён для записи (WIKIJS_WRITE_PREFIX, через запятую). */
  readonly writePrefixes: readonly string[];
  /** Пространство имён страниц задач (WIKIJS_TASKS_PREFIX); должно быть внутри writePrefixes. */
  readonly tasksPrefix: string;
  /** Каталог резервных копий страниц перед изменением (WIKIJS_BACKUP_DIR). */
  readonly backupDir: string;
  /** Адрес и порт HTTP-транспорта MCP (node dist/http.js). */
  readonly httpHost: string;
  readonly httpPort: number;
  /** Файл Bearer-токена для HTTP-транспорта; значение не печатается. */
  readonly httpTokenFile: string;
}

function positiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
}

function booleanFlag(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  return !['0', 'false', 'off', 'no'].includes(raw.trim().toLowerCase());
}

function cleanPrefix(raw: string): string {
  return raw.trim().replace(/^\/+|\/+$/gu, '').replace(/\/{2,}/gu, '/');
}

function prefixList(raw: string | undefined): string[] {
  const values = (raw ?? '').split(',').map(cleanPrefix).filter((value) => value !== '');
  const unique = [...new Set(values)];
  return unique.length > 0 ? unique : [DEFAULT_WRITE_PREFIX];
}

export function isWithinPrefixes(pagePath: string, prefixes: readonly string[]): boolean {
  const clean = cleanPrefix(pagePath);
  return prefixes.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`));
}

export function isSafeWritePath(pagePath: string): boolean {
  const clean = cleanPrefix(pagePath);
  if (clean === '' || clean.length > 300 || clean.includes('\\')) return false;
  const segments = clean.split('/');
  return segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..' && !segment.includes('..'));
}

/**
 * Привести адрес к виду http(s)://host/.../graphql.
 * Принимает и полный адрес GraphQL, и базовый URL вики.
 */
export function normalizeEndpoint(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error('WIKIJS_URL не является корректным http(s)-адресом');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('WIKIJS_URL должен начинаться с http:// или https://');
  }
  url.hash = '';
  url.search = '';
  let pathname = url.pathname.replace(/\/+$/u, '');
  if (!pathname.endsWith('/graphql')) pathname += '/graphql';
  url.pathname = pathname;
  return url.toString();
}

/** Каталог кэша пользователя: на Windows LOCALAPPDATA, на остальных — XDG или ~/.cache. */
function cacheBase(env: NodeJS.ProcessEnv): string {
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA?.trim();
    if (local) return local;
    return path.join(env.USERPROFILE?.trim() || os.homedir(), 'AppData', 'Local');
  }
  const xdg = env.XDG_CACHE_HOME?.trim();
  if (xdg) return xdg;
  return path.join(env.HOME?.trim() || os.homedir(), '.cache');
}

/** Путь индекса по умолчанию: свой файл на каждую пару «адрес + локаль». */
export function defaultIndexFile(base: string, endpoint: string, locale: string): string {
  const key = crypto.createHash('sha256').update(`${endpoint}\n${locale}`).digest('hex').slice(0, 16);
  return path.join(base, 'wikijs-agent-memory', `index-${key}.json`);
}

function resolveIndexFile(env: NodeJS.ProcessEnv, endpoint: string, locale: string): string | undefined {
  const raw = env.WIKIJS_INDEX_FILE?.trim();
  if (raw !== undefined && raw !== '') {
    return ['off', '0', 'false', 'no'].includes(raw.toLowerCase()) ? undefined : path.resolve(raw);
  }
  return defaultIndexFile(cacheBase(env), endpoint, locale);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const rawUrl = env.WIKIJS_URL?.trim() || DEFAULT_ENDPOINT;
  const rawLocale = env.WIKIJS_LOCALE?.trim() || DEFAULT_LOCALE;
  const rawToken = env.WIKIJS_TOKEN?.trim();
  const rawTokenFile = env.WIKIJS_TOKEN_FILE?.trim();
  const batchSize = positiveInt(env.WIKIJS_BATCH_SIZE, DEFAULT_BATCH_SIZE);
  const endpoint = normalizeEndpoint(rawUrl);
  const writeEnabled = booleanFlag(env.WIKIJS_WRITE, false);
  const writePrefixes = prefixList(env.WIKIJS_WRITE_PREFIX);
  const tasksPrefix = cleanPrefix(env.WIKIJS_TASKS_PREFIX?.trim() || `${writePrefixes[0] ?? DEFAULT_WRITE_PREFIX}/${DEFAULT_TASKS_SUBPREFIX}`);
  if (writeEnabled && !isSafeWritePath(tasksPrefix)) throw new Error('WIKIJS_TASKS_PREFIX должен быть корректным путём вики');
  if (writeEnabled && !isWithinPrefixes(tasksPrefix, writePrefixes)) {
    throw new Error('WIKIJS_TASKS_PREFIX должен находиться внутри одного из WIKIJS_WRITE_PREFIX');
  }
  const rawBackupDir = env.WIKIJS_BACKUP_DIR?.trim();
  return {
    endpoint,
    locale: rawLocale,
    timeoutMs: positiveInt(env.WIKIJS_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    cacheTtlMs: positiveInt(env.WIKIJS_CACHE_TTL_MS, DEFAULT_CACHE_TTL_MS),
    batchSize: Math.min(Math.max(batchSize, 1), 50),
    listLimit: Math.min(Math.max(positiveInt(env.WIKIJS_LIST_LIMIT, LIST_LIMIT), 1), 50_000),
    prefetch: booleanFlag(env.WIKIJS_PREFETCH, DEFAULT_PREFETCH),
    indexFile: resolveIndexFile(env, endpoint, rawLocale),
    tokenFromEnv: rawToken ? rawToken : undefined,
    tokenFile: rawTokenFile ? path.resolve(rawTokenFile) : DEFAULT_TOKEN_FILE,
    debug: env.WIKIJS_DEBUG === '1',
    writeEnabled,
    writePrefixes,
    tasksPrefix,
    backupDir: rawBackupDir ? path.resolve(rawBackupDir) : fileURLToPath(new URL('../backups', import.meta.url)),
    httpHost: env.WIKIJS_HTTP_HOST?.trim() || DEFAULT_HTTP_HOST,
    httpPort: Math.min(Math.max(positiveInt(env.WIKIJS_HTTP_PORT, DEFAULT_HTTP_PORT), 1), 65_535),
    httpTokenFile: env.WIKIJS_HTTP_TOKEN_FILE?.trim() ? path.resolve(env.WIKIJS_HTTP_TOKEN_FILE.trim()) : DEFAULT_HTTP_TOKEN_FILE,
  };
}

/** Источник токена для логов и диагностики: только вид источника, без значения. */
export function describeTokenSource(config: ServerConfig): string {
  return config.tokenFromEnv ? 'переменная окружения WIKIJS_TOKEN' : `файл ${config.tokenFile}`;
}
