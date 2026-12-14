#!/usr/bin/env node
/** CLI установки и диагностики: doctor / setup / install / uninstall / secure. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeTokenSource, loadConfig, SERVER_NAME, SERVER_VERSION, type ServerConfig } from './config.js';
import { resolveToken } from './token.js';
import { WikiClient } from './wiki.js';
import { inspectFileSecurity, describeSid, hardenFile } from './security.js';
import { pluralRu } from './text.js';
import {
  DSH_SERVER_NAME,
  installToProfile,
  registrationStatus,
  uninstallFromProfile,
} from './setup.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = path.join(ROOT, 'dist', 'index.js');
const TTY = process.stdout.isTTY === true;
const paint = (code: number, text: string): string => (TTY ? `\u001b[${code}m${text}\u001b[0m` : text);
const ok = (text: string): string => paint(32, '✓') + ' ' + text;
const warn = (text: string): string => paint(33, '!') + ' ' + text;
const bad = (text: string): string => paint(31, '✗') + ' ' + text;
const dim = (text: string): string => paint(2, text);
const bold = (text: string): string => paint(1, text);

interface Summary {
  errors: number;
  warnings: number;
}

function pass(summary: Summary, text: string): void {
  console.log(ok(text));
  void summary;
}

function warning(summary: Summary, text: string): void {
  summary.warnings += 1;
  console.log(warn(text));
}

function failure(summary: Summary, text: string): void {
  summary.errors += 1;
  console.log(bad(text));
}

function section(text: string): void {
  console.log('');
  console.log(bold(text));
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  return value === undefined || value.startsWith('--') ? undefined : value;
}

function fail(message: string, code = 1): never {
  console.error(bad(message));
  process.exit(code);
}

function nodeVersion(): string {
  return process.versions.node;
}

function major(version: string): number {
  return Number(version.split('.')[0] ?? 0);
}

function formatBytes(size: number): string {
  return size < 1024 ? `${size} Б` : `${(size / 1024).toFixed(1)} КБ`;
}

function profileEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const profile = option('profile');
  if (profile !== undefined) env.DSH_PROFILE = profile;
  return env;
}

function configSummary(config: ServerConfig): string {
  return `${config.endpoint} · локаль ${config.locale}`;
}

async function checkTokenAndAcl(summary: Summary): Promise<{ config?: ServerConfig; tokenFile?: string }> {
  let config: ServerConfig;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    failure(summary, `Настройки: ${error instanceof Error ? error.message : String(error)}`);
    return {};
  }
  if (config.tokenFromEnv !== undefined) {
    pass(summary, `Токен: переменная окружения WIKIJS_TOKEN ${dim('(значение не печатается)')}`);
    return { config };
  }
  let token: string;
  try {
    token = resolveToken({ tokenFromEnv: undefined, tokenFile: config.tokenFile });
  } catch (error) {
    failure(summary, `Токен: ${error instanceof Error ? error.message : String(error)}`);
    return { config };
  }
  const size = fs.statSync(config.tokenFile).size;
  pass(summary, `Токен: файл ${config.tokenFile} (${formatBytes(size)})`);
  void token;

  const security = inspectFileSecurity(config.tokenFile);
  if (security.error !== undefined) {
    warning(summary, `Права на файл токена: ${security.error}`);
  } else if (security.broadSids.length > 0) {
    warning(summary, `Права на токен шире нужного: ${security.broadSids.map(describeSid).join(', ')}`);
    console.log(dim('   исправить: npm run secure'));
  } else {
    pass(summary, 'Права на файл токена: только вы, SYSTEM и Администраторы');
  }
  return { config, tokenFile: config.tokenFile };
}

interface WikiCheck {
  readonly pages: number;
  readonly published: number;
  readonly listMs: number;
  readonly warmMs: number;
  readonly searchMs: number;
}

async function checkWiki(summary: Summary, config: ServerConfig): Promise<WikiCheck | undefined> {
  const client = new WikiClient({ config });
  let listMs = 0;
  try {
    const started = performance.now();
    const pages = await client.listPages();
    listMs = performance.now() - started;
    const published = pages.filter((page) => page.isPublished).length;
    pass(summary, `Wiki.js: ${pages.length} ${pluralRu(pages.length, 'страница', 'страницы', 'страниц')} (${published} опубликовано), ${listMs.toFixed(0)} мс — ${configSummary(config)}`);

    const warmStart = performance.now();
    await client.warm();
    const warmMs = performance.now() - warmStart;
    pass(summary, `Поисковый кэш: ${published} ${pluralRu(published, 'страница', 'страницы', 'страниц')} за ${warmMs.toFixed(0)} мс`);

    const searchStart = performance.now();
    await client.search('проверка', { limit: 1 });
    const searchMs = performance.now() - searchStart;
    pass(summary, `Поиск: тёплый ответ ${searchMs.toFixed(1)} мс`);
    return { pages: pages.length, published, listMs, warmMs, searchMs };
  } catch (error) {
    failure(summary, `Wiki.js: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

function checkProfile(summary: Summary): boolean {
  const status = registrationStatus(profileEnv());
  const profile = profileEnv().DSH_PROFILE ?? 'desktop';
  if (!status.exists) {
    warning(summary, `DSH: патч профиля ${profile} не найден (${status.patchPath})`);
    return false;
  }
  if (status.registered) {
    pass(summary, `DSH: сервер ${DSH_SERVER_NAME} зарегистрирован в профиле ${profile}`);
    return true;
  }
  warning(summary, `DSH: сервер ${DSH_SERVER_NAME} ещё не зарегистрирован в профиле ${profile}`);
  console.log(dim('   установить: npm run setup'));
  return false;
}

async function runDoctor(summary: Summary): Promise<void> {
  console.log(bold(`${SERVER_NAME} ${SERVER_VERSION}`) + dim(' — проверка окружения'));
  section('Среда');
  if (major(nodeVersion()) >= 24) pass(summary, `Node.js ${nodeVersion()}`);
  else failure(summary, `Node.js ${nodeVersion()}: нужен 24 или новее`);
  if (fs.existsSync(SERVER_ENTRY)) pass(summary, `Сервер собран: ${SERVER_ENTRY}`);
  else failure(summary, `Нет сборки: ${SERVER_ENTRY}. Выполните npm run build`);

  section('Доступ');
  const token = await checkTokenAndAcl(summary);
  if (token.config !== undefined) await checkWiki(summary, token.config);

  section('DSH');
  checkProfile(summary);

  section('Итог');
  if (summary.errors === 0 && summary.warnings === 0) {
    console.log(ok('Всё готово: сервер можно подключать.'));
  } else if (summary.errors === 0) {
    console.log(warn(`Ошибок нет, предупреждений: ${summary.warnings}.`));
  } else {
    console.log(bad(`Ошибок: ${summary.errors}, предупреждений: ${summary.warnings}.`));
  }
}

async function preflight(summary: Summary): Promise<{ config: ServerConfig } | undefined> {
  if (major(nodeVersion()) < 24) {
    failure(summary, `Node.js ${nodeVersion()}: нужен 24 или новее`);
    return undefined;
  }
  if (!fs.existsSync(SERVER_ENTRY)) {
    failure(summary, `Нет сборки: ${SERVER_ENTRY}`);
    return undefined;
  }
  const token = await checkTokenAndAcl(summary);
  if (token.config === undefined) return undefined;
  const client = new WikiClient({ config: token.config });
  try {
    const pages = await client.listPages();
    pass(summary, `Wiki.js отвечает: ${pages.length} ${pluralRu(pages.length, 'страница', 'страницы', 'страниц')}`);
  } catch (error) {
    failure(summary, `Wiki.js: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
  return { config: token.config };
}

function normalizeHttpUrl(raw: string | undefined): string {
  if (raw === undefined) fail('--http требует URL, например: --http http://127.0.0.1:8790/mcp');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail(`--http: некорректный URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail('--http: URL должен начинаться с http:// или https://');
  if (url.username !== '' || url.password !== '') fail('--http: не передавайте учётные данные в URL — токен идёт в заголовке Authorization');
  if (url.hash !== '') fail('--http: URL не должен содержать #фрагмент');
  return raw.trim();
}

/** Создать токен HTTP или проверить существующий и сузить права. Возвращает false, если токен непригоден. */
function ensureHttpToken(summary: Summary, config: ServerConfig, rotate: boolean): boolean {
  const tokenFile = config.httpTokenFile;
  const exists = fs.existsSync(tokenFile);
  if (!exists || rotate) {
    fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
    const token = crypto.randomBytes(32).toString('base64url');
    fs.writeFileSync(tokenFile, `${token}\n`, 'utf8');
    try {
      const hardened = hardenFile(tokenFile);
      pass(summary, `${exists ? 'Токен HTTP пересоздан' : 'Токен HTTP создан'}: ${tokenFile} (${token.length} символов, значение не печатается)`);
      if (hardened.after.broadSids.length > 0) warning(summary, `Права на токен HTTP шире нужного: ${hardened.after.broadSids.map(describeSid).join(', ')}`);
      else pass(summary, 'Права на файл токена HTTP: только вы, SYSTEM и Администраторы');
    } catch (error) {
      warning(summary, `Токен HTTP создан, но ужесточить права не удалось: ${error instanceof Error ? error.message : String(error)}`);
    }
    return true;
  }
  const token = fs.readFileSync(tokenFile, 'utf8').replace(/^\uFEFF/u, '').trim();
  if (token.length < 16) {
    failure(summary, `Токен HTTP в ${tokenFile} пуст или короче 16 символов. Пересоздайте: node dist/cli.js http-token --force`);
    return false;
  }
  pass(summary, `Токен HTTP уже есть: ${tokenFile} (${token.length} символов, значение не печатается). Для пересоздания: --force`);
  try {
    const hardened = hardenFile(tokenFile);
    if (hardened.after.broadSids.length > 0) warning(summary, `Права на токен HTTP шире нужного: ${hardened.after.broadSids.map(describeSid).join(', ')}`);
    else pass(summary, 'Права на файл токена HTTP: только вы, SYSTEM и Администраторы');
  } catch (error) {
    warning(summary, `Проверить/ужесточить права на токен HTTP не удалось: ${error instanceof Error ? error.message : String(error)}`);
  }
  return true;
}

function install(summary: Summary, config: ServerConfig): void {
  const writeFlag = hasFlag('no-write') ? false : hasFlag('write') ? true : undefined;
  const httpFlag = hasFlag('http');
  const httpUrl = httpFlag ? normalizeHttpUrl(option('http')) : undefined;
  if (httpFlag && writeFlag !== undefined) fail('--write и --no-write действуют только для локального stdio; режим HTTP-сервера задаётся его окружением (WIKIJS_WRITE=1 при запуске)');
  if (httpFlag) {
    if (!fs.existsSync(config.httpTokenFile)) fail(`Нет файла токена HTTP: ${config.httpTokenFile}. Создайте: node dist/cli.js http-token`);
    const token = fs.readFileSync(config.httpTokenFile, 'utf8').replace(/^\uFEFF/u, '').trim();
    if (token.length < 16) fail(`Токен HTTP в ${config.httpTokenFile} пуст или короче 16 символов. Пересоздайте: node dist/cli.js http-token --force`);
  }
  const target = {
    command: process.execPath,
    serverEntry: SERVER_ENTRY,
    tokenFile: config.tokenFile,
    ...(httpFlag ? { transport: 'http' as const, httpUrl, httpTokenFile: config.httpTokenFile } : {}),
    ...(!httpFlag && writeFlag !== undefined ? { write: writeFlag } : {}),
  };
  const result = installToProfile(target, profileEnv());
  if (result.status === 'already') {
    pass(summary, `DSH: сервер уже зарегистрирован в ${result.paths.patchPath} — изменений нет`);
  } else {
    pass(summary, `DSH: ${result.status === 'updated' ? 'обновлён' : 'зарегистрирован'} сервер в ${result.paths.patchPath}`);
    if (httpFlag) {
      console.log(dim(`   подключение по URL: ${httpUrl} (Streamable HTTP, Bearer-токен из ${config.httpTokenFile})`));
      console.log(dim('   режим записи для URL задаётся окружением HTTP-сервера (WIKIJS_WRITE=1 при его запуске)'));
    }
    if (!httpFlag && writeFlag === true) console.log(dim('   режим записи: WIKIJS_WRITE=1 добавлен в env строки сервера'));
    if (!httpFlag && writeFlag === false) console.log(dim('   режим записи: WIKIJS_WRITE убран из env строки сервера'));
    for (const backup of result.backups) console.log(dim(`   бэкап: ${backup}`));
  }
  console.log(dim('   DSH применяет патч профиля автоматически; проверьте Плагины → Коннекторы.'));
}

function secure(summary: Summary): boolean {
  let config: ServerConfig;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    failure(summary, `Настройки: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
  if (config.tokenFromEnv !== undefined) {
    pass(summary, `Токен из WIKIJS_TOKEN: права файла не нужны (${describeTokenSource(config)})`);
    return true;
  }
  try {
    const result = hardenFile(config.tokenFile);
    if (result.after.broadSids.length > 0) {
      warning(summary, `Права всё ещё шире нужного: ${result.after.broadSids.map(describeSid).join(', ')}`);
      return false;
    }
    if (!result.changed) {
      pass(summary, `Права на токен уже только у вас, SYSTEM и Администраторы: ${config.tokenFile}`);
      return true;
    }
    pass(summary, `Права на токен ужесточены: ${config.tokenFile}`);
    return true;
  } catch (error) {
    failure(summary, `Не удалось ужесточить права: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

function usage(): void {
  console.log(`${SERVER_NAME} ${SERVER_VERSION}

${bold('Команды')}
  doctor     Проверить Node, токен, права, Wiki.js и регистрацию в DSH
  setup      Полная настройка: doctor, права на токен, регистрация в DSH
  install    Зарегистрировать сервер в профиле DSH (с бэкапом патча)
  uninstall  Убрать сервер из профиля DSH (с бэкапом патча)
  secure     Закрыть права на файл токена (только вы, SYSTEM, Администраторы)
  http-token Создать/показать файл Bearer-токена для HTTP-транспорта (--force пересоздать)

${bold('Параметры')}
  --profile <name>   профиль DSH, по умолчанию desktop или $DSH_PROFILE
  --no-secure        setup без изменения прав на файл токена
  --write            добавить в строку stdio-сервера WIKIJS_WRITE=1 (запись и память задач)
  --no-write         убрать WIKIJS_WRITE из строки stdio-сервера (только чтение)
  --http <url>       подключить сервер в DSH по URL (Streamable HTTP) вместо локальной команды;
                     режим записи тогда задаётся окружением HTTP-сервера при его запуске
  --version          версия сервера
  --help             эта справка`);
}

async function main(): Promise<void> {
  if (hasFlag('version') || process.argv.includes('-v')) {
    console.log(`${SERVER_NAME} ${SERVER_VERSION}`);
    return;
  }
  if (hasFlag('help') || process.argv.includes('-h')) {
    usage();
    return;
  }
  const command = process.argv.slice(2).find((arg) => !arg.startsWith('-') && arg !== optionNameValue()) ?? 'doctor';
  const summary: Summary = { errors: 0, warnings: 0 };

  switch (command) {
    case 'doctor': {
      await runDoctor(summary);
      if (summary.errors > 0) process.exitCode = 1;
      return;
    }
    case 'install': {
      console.log(bold(`${SERVER_NAME} ${SERVER_VERSION}`) + dim(' — регистрация в DSH'));
      const ready = await preflight(summary);
      if (ready === undefined) {
        console.error(bad('Регистрация отменена: сначала исправьте ошибки выше.'));
        process.exitCode = 1;
        return;
      }
      install(summary, ready.config);
      return;
    }
    case 'uninstall': {
      console.log(bold(`${SERVER_NAME} ${SERVER_VERSION}`) + dim(' — удаление из DSH'));
      const result = uninstallFromProfile(profileEnv());
      if (result.status === 'absent') {
        pass(summary, `DSH: строка ${DSH_SERVER_NAME} в патче не найдена — изменений нет`);
      } else {
        pass(summary, `DSH: сервер удалён из ${result.paths.patchPath}`);
        for (const backup of result.backups) console.log(dim(`   бэкап: ${backup}`));
      }
      return;
    }
    case 'secure': {
      console.log(bold(`${SERVER_NAME} ${SERVER_VERSION}`) + dim(' — права на токен'));
      if (!secure(summary)) process.exitCode = 1;
      return;
    }
    case 'http-token': {
      console.log(bold(`${SERVER_NAME} ${SERVER_VERSION}`) + dim(' — токен HTTP-транспорта'));
      const config = loadConfig(process.env);
      if (!ensureHttpToken(summary, config, hasFlag('force'))) process.exitCode = 1;
      return;
    }
    case 'setup': {
      console.log(bold(`${SERVER_NAME} ${SERVER_VERSION}`) + dim(' — полная настройка'));
      const ready = await preflight(summary);
      if (ready === undefined) {
        console.error(bad('Настройка отменена: сначала исправьте ошибки выше.'));
        process.exitCode = 1;
        return;
      }
      if (!hasFlag('no-secure')) {
        section('Права на токен');
        secure(summary);
      }
      if (hasFlag('http')) {
        section('Токен HTTP-транспорта');
        if (!ensureHttpToken(summary, ready.config, false)) {
          console.error(bad('Настройка отменена: токен HTTP непригоден.'));
          process.exitCode = 1;
          return;
        }
      }
      section('DSH');
      install(summary, ready.config);
      section('Проверка');
      checkProfile(summary);
      console.log('');
      console.log(ok('Готово. Откройте Плагины → Коннекторы: сервер wikijs должен быть включён.'));
      return;
    }
    default:
      usage();
      process.exitCode = 2;
  }
}

function optionNameValue(): string | undefined {
  return option('profile');
}

main().catch((error: unknown) => {
  console.error(bad(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
