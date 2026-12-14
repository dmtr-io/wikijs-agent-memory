/** Установка и удаление строки MCP-сервера в профиле DSH. Без секретов: в патч попадает только путь к серверу. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DSH_SERVER_ROW_ID = 'mcp-server-wikijs';
export const DSH_SERVER_NAME = 'wikijs';
export const MANAGED_BEGIN = '# >>> wikijs-agent-memory';
export const MANAGED_END = '# <<< wikijs-agent-memory';

export interface ProfilePaths {
  readonly dshHome: string;
  readonly profile: string;
  readonly patchPath: string;
  readonly packagePath: string;
}

export interface InstallTarget {
  /** Полный путь к node.exe, которым запускается сервер. */
  readonly command: string;
  /** Полный путь к dist/index.js. */
  readonly serverEntry: string;
  /** Путь к вики, для комментария в патче (не секрет). */
  readonly tokenFile: string;
  /** Добавить в config.env строки сервера WIKIJS_WRITE=1 (режим записи и памяти задач). */
  readonly write?: boolean;
  /** Подключение по URL (Streamable HTTP) вместо локальной команды stdio. */
  readonly transport?: 'stdio' | 'http';
  readonly httpUrl?: string;
  /** Файл Bearer-токена для HTTP-подключения; в патч попадает только путь в !!js-выражении. */
  readonly httpTokenFile?: string;
}

export interface UpsertResult {
  readonly text: string;
  readonly changed: boolean;
  readonly action: 'inserted' | 'updated' | 'unchanged';
  readonly conflict?: string;
}

export interface InstallResult {
  readonly status: 'installed' | 'updated' | 'already';
  readonly paths: ProfilePaths;
  readonly backups: readonly string[];
  readonly text: string;
}

export interface RemoveResult {
  readonly status: 'removed' | 'absent';
  readonly paths: ProfilePaths;
  readonly backups: readonly string[];
  readonly text: string;
}

function timestamp(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export function resolveProfilePaths(env: NodeJS.ProcessEnv = process.env): ProfilePaths {
  const dshHome = env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh');
  const profile = env.DSH_PROFILE?.trim() || 'desktop';
  return {
    dshHome,
    profile,
    patchPath: path.join(dshHome, 'profiles', profile, 'cordis.patch.yml'),
    packagePath: path.join(dshHome, 'profiles', profile, 'package.json'),
  };
}

/** Блок патча: insert строки mcp-server-wikijs. Токен здесь не упоминается по значению. */
export function buildManagedBlock(target: InstallTarget): string {
  if (target.transport === 'http') {
    const url = target.httpUrl?.trim() ?? '';
    if (url === '') throw new Error('Для HTTP-подключения нужен URL (target.httpUrl).');
    const tokenFile = (target.httpTokenFile ?? '').replace(/\\/gu, '/').replace(/'/gu, "\\'");
    const authExpression = JSON.stringify(`'Bearer ' + process.getBuiltinModule('node:fs').readFileSync('${tokenFile}', 'utf8').trim()`);
    return [
      MANAGED_BEGIN,
      '# MCP-сервер Wiki.js по URL (Streamable HTTP); Bearer-токен читается из secrets при старте DSH.',
      `# Источник: ${target.serverEntry}. Удалить: node dist/cli.js uninstall`,
      `# Токен: ${target.tokenFile} (значение в патч не попадает); доступ к HTTP-серверу — Bearer из ${tokenFile}.`,
      '- insert:',
      `    - id: ${DSH_SERVER_ROW_ID}`,
      '      name: "@deepseek-ai/dsh-mcp-manager/server"',
      '      config:',
      `        serverName: ${DSH_SERVER_NAME}`,
      '        transport: streamable-http',
      `        url: ${JSON.stringify(url)}`,
      '        headers:',
      `          Authorization: !!js ${authExpression}`,
      MANAGED_END,
    ].join('\n');
  }
  const command = JSON.stringify(target.command);
  const entry = JSON.stringify(target.serverEntry);
  return [
    MANAGED_BEGIN,
    target.write === true
      ? '# Локальный MCP-сервер Wiki.js: чтение и запись в разрешённых пространствах имён (WIKIJS_WRITE=1).'
      : '# Локальный MCP-сервер Wiki.js только для чтения (wiki_tree, wiki_search, wiki_read).',
    `# Источник: ${target.serverEntry}. Удалить: node dist/cli.js uninstall`,
    `# Токен: ${target.tokenFile} (значение в патч не попадает).`,
    '- insert:',
    `    - id: ${DSH_SERVER_ROW_ID}`,
    '      name: "@deepseek-ai/dsh-mcp-manager/server"',
    '      config:',
    `        serverName: ${DSH_SERVER_NAME}`,
    '        transport: stdio',
    ...(target.write === true ? ['        env:', '          WIKIJS_WRITE: "1"'] : []),
    `        command: ${command}`,
    '        args:',
    `          - ${entry}`,
    MANAGED_END,
  ].join('\n');
}

/**
 * Чужие top-level строки патча, попавшие внутрь наших маркеров (например, строка ui-cua, дописанная DSH UI):
 * первая строка верхнего уровня после `- insert:` с отступом 0 и до конца блока. Их нельзя терять при обновлении.
 */
function extractForeignTail(blockText: string): string {
  const lines = blockText.split(/\r?\n/u);
  let first = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line === MANAGED_BEGIN || line === MANAGED_END) continue;
    if (/^- insert:\s*$/u.test(line)) continue;
    if (/^- /u.test(line)) { first = index; break; }
  }
  if (first === -1) return '';
  return lines.slice(first).filter((line) => line !== MANAGED_END).join('\n').replace(/\s+$/u, '');
}

/** Есть ли внутри управляемого блока включённый WIKIJS_WRITE=1. */
function managedBlockHasWrite(text: string): boolean {
  const range = findManagedRange(text);
  if (range === undefined) return false;
  return /^\s+WIKIJS_WRITE:\s*["']?1["']?\s*$/mu.test(text.slice(range.begin, range.end));
}

function findManagedRange(text: string): { begin: number; end: number } | undefined {
  const begin = text.indexOf(MANAGED_BEGIN);
  const end = text.indexOf(MANAGED_END);
  if (begin === -1 && end === -1) return undefined;
  if (begin === -1 || end === -1 || end < begin) {
    throw new Error('В профиле найден только один маркер wikijs-agent-memory. Исправьте блок вручную перед установкой.');
  }
  return { begin, end: end + MANAGED_END.length };
}

/** Идемпотентно вставить или обновить управляемый блок, не трогая остальной патч. */
export function upsertManagedBlock(text: string, block: string): UpsertResult {
  const range = findManagedRange(text);
  if (range !== undefined) {
    const current = text.slice(range.begin, range.end);
    const foreign = extractForeignTail(current);
    let candidate = block.trim();
    if (foreign !== '') {
      const endAt = candidate.lastIndexOf(`\n${MANAGED_END}`);
      if (endAt !== -1) candidate = `${candidate.slice(0, endAt)}\n${foreign}\n${MANAGED_END}`;
    }
    if (current.trim() === candidate) return { text, changed: false, action: 'unchanged' };
    const next = text.slice(0, range.begin) + candidate + text.slice(range.end);
    return { text: ensureFinalNewline(next), changed: true, action: 'updated' };
  }
  if (text.includes(DSH_SERVER_ROW_ID) || text.includes(`serverName: ${DSH_SERVER_NAME}`)) {
    return {
      text,
      changed: false,
      action: 'unchanged',
      conflict: `В патче уже есть строка ${DSH_SERVER_ROW_ID} без маркеров. Удалите её вручную или переименуйте этот сервер.`,
    };
  }
  const base = text.replace(/\s*$/u, '');
  const next = `${base === '' ? '' : `${base}\n\n`}${block.trim()}\n`;
  return { text: next, changed: true, action: 'inserted' };
}

export function removeManagedBlock(text: string): { text: string; removed: boolean } {
  const range = findManagedRange(text);
  if (range === undefined) return { text, removed: false };
  const foreign = extractForeignTail(text.slice(range.begin, range.end));
  const before = text.slice(0, range.begin).replace(/\s*$/u, '');
  const after = text.slice(range.end).replace(/^\s*/u, '');
  const joined = [before, foreign, after].filter((part) => part !== '').join('\n\n');
  return { text: joined === '' ? '' : `${joined}\n`, removed: true };
}

export function isRegistered(text: string): boolean {
  return text.includes(MANAGED_BEGIN) || text.includes(DSH_SERVER_ROW_ID) || text.includes(`serverName: ${DSH_SERVER_NAME}`);
}

function ensureFinalNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}

function backupFile(file: string): string | undefined {
  if (!fs.existsSync(file)) return undefined;
  const backup = `${file}.bak-${timestamp()}`;
  fs.copyFileSync(file, backup);
  return backup;
}

export function installToProfile(target: InstallTarget, env: NodeJS.ProcessEnv = process.env): InstallResult {
  const paths = resolveProfilePaths(env);
  if (!fs.existsSync(paths.patchPath)) throw new Error(`Не найден патч профиля: ${paths.patchPath}`);
  const original = fs.readFileSync(paths.patchPath, 'utf8');
  const effectiveTarget: InstallTarget = target.write === undefined ? { ...target, write: managedBlockHasWrite(original) } : target;
  const upsert = upsertManagedBlock(original, buildManagedBlock(effectiveTarget));
  if (upsert.conflict !== undefined) throw new Error(upsert.conflict);
  if (!upsert.changed) return { status: 'already', paths, backups: [], text: original };

  const backups: string[] = [];
  const patchBackup = backupFile(paths.patchPath);
  if (patchBackup !== undefined) backups.push(patchBackup);
  const packageBackup = backupFile(paths.packagePath);
  if (packageBackup !== undefined) backups.push(packageBackup);
  fs.writeFileSync(paths.patchPath, ensureFinalNewline(upsert.text), 'utf8');
  return { status: upsert.action === 'updated' ? 'updated' : 'installed', paths, backups, text: upsert.text };
}

export function uninstallFromProfile(env: NodeJS.ProcessEnv = process.env): RemoveResult {
  const paths = resolveProfilePaths(env);
  if (!fs.existsSync(paths.patchPath)) throw new Error(`Не найден патч профиля: ${paths.patchPath}`);
  const original = fs.readFileSync(paths.patchPath, 'utf8');
  const removal = removeManagedBlock(original);
  if (!removal.removed) return { status: 'absent', paths, backups: [], text: original };
  const backups: string[] = [];
  const patchBackup = backupFile(paths.patchPath);
  if (patchBackup !== undefined) backups.push(patchBackup);
  fs.writeFileSync(paths.patchPath, removal.text, 'utf8');
  return { status: 'removed', paths, backups, text: removal.text };
}

export interface RegistrationStatus {
  readonly registered: boolean;
  readonly managed: boolean;
  readonly patchPath: string;
  readonly exists: boolean;
}

export function registrationStatus(env: NodeJS.ProcessEnv = process.env): RegistrationStatus {
  const paths = resolveProfilePaths(env);
  const exists = fs.existsSync(paths.patchPath);
  const text = exists ? fs.readFileSync(paths.patchPath, 'utf8') : '';
  return { registered: isRegistered(text), managed: text.includes(MANAGED_BEGIN), patchPath: paths.patchPath, exists };
}
