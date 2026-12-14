/** Проверка и ужесточение прав на файл токена. Значение токена не читает и не печатает. */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

export interface AclAce {
  readonly sid: string;
  readonly allow: boolean;
  readonly rights: string;
}

export interface SecurityReport {
  readonly platform: NodeJS.Platform;
  readonly file: string;
  readonly exists: boolean;
  readonly currentUserSid?: string;
  readonly owner?: string;
  readonly aces: readonly AclAce[];
  /** SID, у которых есть доступ сверх текущего пользователя, SYSTEM и Администраторов. */
  readonly broadSids: readonly string[];
  readonly mode?: number;
  readonly error?: string;
}

interface PowerShellAcl {
  currentUser?: string;
  owner?: string;
  aces?: Array<{ sid?: string; allow?: boolean; rights?: string }> | { sid?: string; allow?: boolean; rights?: string };
}

const BASE_ALLOWED_SIDS = new Set(['S-1-5-18', 'S-1-5-32-544']);

/** Чистая функция: какие принципалы шире, чем текущий пользователь/SYSTEM/Администраторы. */
export function analyzeAces(currentUserSid: string | undefined, aces: readonly AclAce[]): string[] {
  const allowed = new Set(BASE_ALLOWED_SIDS);
  if (currentUserSid !== undefined && currentUserSid !== '') allowed.add(currentUserSid);
  const broad = new Set<string>();
  for (const ace of aces) {
    if (ace.allow && !allowed.has(ace.sid)) broad.add(ace.sid);
  }
  return [...broad];
}

export function describeSid(sid: string): string {
  switch (sid) {
    case 'S-1-1-0': return 'Все (Everyone)';
    case 'S-1-5-11': return 'Прошедшие проверку (Authenticated Users)';
    case 'S-1-5-32-545': return 'Пользователи (Users)';
    case 'S-1-5-32-546': return 'Гости (Guests)';
    case 'S-1-5-32-544': return 'Администраторы';
    case 'S-1-5-18': return 'SYSTEM';
    default: return sid;
  }
}

function runPowerShell(script: string, file: string): string {
  // Дочерний Windows PowerShell 5.1 должен собрать свой PSModulePath: унаследованный
  // путь от PowerShell 7 ломает автозагрузку Microsoft.PowerShell.Security (Get-Acl/Set-Acl).
  const env: NodeJS.ProcessEnv = { ...process.env, WIKI_MCP_ACL_FILE: file };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PSMODULEPATH') delete env[key];
  }
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20_000,
    env,
  });
}

function inspectWindows(file: string): SecurityReport {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$acl = Get-Acl -LiteralPath $env:WIKI_MCP_ACL_FILE',
    '$current = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    '$aces = @($acl.Access | ForEach-Object { [pscustomobject]@{ sid = $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value; allow = ($_.AccessControlType.ToString() -ne \'Deny\'); rights = $_.FileSystemRights.ToString() } })',
    '[pscustomobject]@{ currentUser = $current; owner = $acl.Owner; aces = $aces } | ConvertTo-Json -Compress -Depth 6',
  ].join('; ');
  try {
    const parsed = JSON.parse(runPowerShell(script, file).trim()) as PowerShellAcl;
    const raw = parsed.aces === undefined ? [] : Array.isArray(parsed.aces) ? parsed.aces : [parsed.aces];
    const aces: AclAce[] = raw.map((ace) => ({
      sid: typeof ace.sid === 'string' ? ace.sid : 'unknown',
      allow: ace.allow !== false,
      rights: typeof ace.rights === 'string' ? ace.rights : '',
    }));
    return {
      platform: 'win32',
      file,
      exists: true,
      currentUserSid: parsed.currentUser,
      owner: parsed.owner,
      aces,
      broadSids: analyzeAces(parsed.currentUser, aces),
    };
  } catch (error) {
    return {
      platform: 'win32', file, exists: true, aces: [], broadSids: [],
      error: `Не удалось прочитать ACL: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Отчёт о правах на файл токена: без чтения содержимого. */
export function inspectFileSecurity(file: string): SecurityReport {
  if (!fs.existsSync(file)) {
    return { platform: process.platform, file, exists: false, aces: [], broadSids: [], error: 'файл не найден' };
  }
  if (process.platform === 'win32') return inspectWindows(file);
  try {
    const mode = fs.statSync(file).mode & 0o777;
    const broadSids = (mode & 0o077) !== 0 ? [`mode ${mode.toString(8)}`] : [];
    return { platform: process.platform, file, exists: true, aces: [], broadSids, mode };
  } catch (error) {
    return {
      platform: process.platform, file, exists: true, aces: [], broadSids: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Оставить на файле только текущего пользователя, SYSTEM и Администраторов. */
export function hardenFile(file: string): { before: SecurityReport; after: SecurityReport; changed: boolean } {
  if (!fs.existsSync(file)) throw new Error(`Файл токена не найден: ${file}`);
  const before = inspectFileSecurity(file);
  // Защищённый DACL нельзя записать повторно без SeSecurityPrivilege, которого у обычной
  // сессии администратора нет: уже ужесточённый файл не трогаем.
  if (before.error === undefined && before.broadSids.length === 0 && before.aces.length > 0) {
    return { before, after: before, changed: false };
  }
  if (process.platform === 'win32') {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      '$path = $env:WIKI_MCP_ACL_FILE',
      '$acl = Get-Acl -LiteralPath $path',
      '$acl.SetAccessRuleProtection($true, $false)',
      'foreach ($rule in @($acl.Access)) { [void]$acl.RemoveAccessRule($rule) }',
      '$current = [System.Security.Principal.WindowsIdentity]::GetCurrent().User',
      '$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($current, \'FullControl\', \'Allow\')))',
      "foreach ($sidText in @('S-1-5-18', 'S-1-5-32-544')) { $sid = New-Object System.Security.Principal.SecurityIdentifier($sidText); $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'Allow'))) }",
      'Set-Acl -LiteralPath $path -AclObject $acl',
    ].join('; ');
    runPowerShell(script, file);
  } else {
    fs.chmodSync(file, 0o600);
  }
  const after = inspectFileSecurity(file);
  return { before, after, changed: after.broadSids.length < before.broadSids.length };
}
