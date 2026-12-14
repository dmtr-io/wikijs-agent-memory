import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  MANAGED_BEGIN,
  MANAGED_END,
  buildManagedBlock,
  isRegistered,
  installToProfile,
  removeManagedBlock,
  resolveProfilePaths,
  upsertManagedBlock,
} from '../dist/setup.js';
import { analyzeAces, hardenFile, inspectFileSecurity } from '../dist/security.js';

const target = {
  command: 'C:\\Program Files\\nodejs\\node.exe',
  serverEntry: 'C:\\app\\mcp\\dist\\index.js',
  tokenFile: 'C:\\app\\secrets\\wikijs.token',
};

const OTHER = `# чужой патч
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    model: deepseek-flash
`;

test('buildManagedBlock: insert строки mcp-сервера без секретов', () => {
  const block = buildManagedBlock(target);
  assert.match(block, new RegExp(`^${MANAGED_BEGIN.replace('#', '\\#')}`));
  assert.match(block, new RegExp(`${MANAGED_END.replace('#', '\\#')}$`));
  assert.match(block, /- insert:/);
  assert.match(block, /- id: mcp-server-wikijs/);
  assert.match(block, /name: "@deepseek-ai\/dsh-mcp-manager\/server"/);
  assert.match(block, /serverName: wikijs/);
  assert.match(block, /transport: stdio/);
  assert.match(block, /command: "C:\\\\Program Files\\\\nodejs\\\\node\.exe"/);
  assert.match(block, /- "C:\\\\app\\\\mcp\\\\dist\\\\index\.js"/);
  assert.equal(block.includes('Bearer'), false);
  assert.equal(block.includes('tokenValue'), false);
});

test('buildManagedBlock: write добавляет WIKIJS_WRITE=1 в env строки сервера', () => {
  const block = buildManagedBlock({ ...target, write: true });
  assert.match(block, /^        env:\n          WIKIJS_WRITE: "1"$/m);
  assert.match(block, /WIKIJS_WRITE=1/);
  assert.equal(block.includes('только для чтения'), false);
  assert.equal(buildManagedBlock(target).includes('WIKIJS_WRITE'), false);
});

test('upsertManagedBlock: идемпотентность, обновление и сохранение чужого патча', () => {
  const block = buildManagedBlock(target);
  const first = upsertManagedBlock(OTHER, block);
  assert.equal(first.changed, true);
  assert.equal(first.action, 'inserted');
  assert.match(first.text, /agent-default-model/);
  assert.match(first.text, /mcp-server-wikijs/);
  assert.equal(first.text.match(/mcp-server-wikijs/g).length, 1);

  const second = upsertManagedBlock(first.text, block);
  assert.equal(second.changed, false);
  assert.equal(second.action, 'unchanged');
  assert.equal(second.text, first.text);

  const otherTarget = { ...target, serverEntry: 'C:\\app\\mcp\\dist\\index.js', command: 'C:\\nodejs\\node.exe' };
  const updated = upsertManagedBlock(first.text, buildManagedBlock(otherTarget));
  assert.equal(updated.changed, true);
  assert.equal(updated.action, 'updated');
  assert.match(updated.text, /C:\\\\nodejs\\\\node\.exe/);
  assert.equal(updated.text.match(/mcp-server-wikijs/g).length, 1);
});

test('upsertManagedBlock: чужую строку без маркеров не перезаписывает', () => {
  const foreign = `${OTHER}- insert:\n    - id: mcp-server-wikijs\n      name: "@deepseek-ai/dsh-mcp-manager/server"\n`;
  const result = upsertManagedBlock(foreign, buildManagedBlock(target));
  assert.equal(result.changed, false);
  assert.match(result.conflict ?? '', /без маркеров/);
  assert.equal(result.text, foreign);
});

test('upsertManagedBlock: сохраняет чужие строки внутри маркеров при обновлении и удалении', () => {
  const withBlock = upsertManagedBlock(OTHER, buildManagedBlock(target)).text;
  const foreign = '- id: ui-cua\n  name: "@deepseek-ai/dsh-cua"\n  config:\n    enabled: true\n\n';
  const injected = withBlock.replace(MANAGED_END, `${foreign}${MANAGED_END}`);
  const updated = upsertManagedBlock(injected, buildManagedBlock({ ...target, write: true }));
  assert.equal(updated.changed, true);
  assert.equal(updated.action, 'updated');
  assert.match(updated.text, /WIKIJS_WRITE: "1"/);
  assert.match(updated.text, /- id: ui-cua\n  name: "@deepseek-ai\/dsh-cua"\n  config:\n    enabled: true/);
  assert.equal(updated.text.match(/mcp-server-wikijs/g).length, 1);
  assert.equal(updated.text.split(MANAGED_BEGIN).length - 1, 1);
  assert.equal(updated.text.split(MANAGED_END).length - 1, 1);
  const same = upsertManagedBlock(updated.text, buildManagedBlock({ ...target, write: true }));
  assert.equal(same.changed, false);
  assert.equal(same.action, 'unchanged');
  const removed = removeManagedBlock(updated.text);
  assert.equal(removed.removed, true);
  assert.match(removed.text, /- id: ui-cua/);
  assert.equal(removed.text.includes('mcp-server-wikijs'), false);
  assert.equal(isRegistered(removed.text), false);
});

test('installToProfile: --write включает env, повторный install без флага его сохраняет', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wikijs-setup-'));
  const profileDir = path.join(dir, 'profiles', 'desktop');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), OTHER, 'utf8');
  fs.writeFileSync(path.join(profileDir, 'package.json'), '{"name":"test"}\n', 'utf8');
  const env = { DSH_HOME: dir, DSH_PROFILE: 'desktop' };
  try {
    const first = installToProfile({ ...target, write: true }, env);
    assert.equal(first.status, 'installed');
    assert.match(fs.readFileSync(first.paths.patchPath, 'utf8'), /WIKIJS_WRITE: "1"/);
    assert.ok(first.backups.some((backup) => backup.includes('cordis.patch.yml.bak-')));
    assert.ok(first.backups.some((backup) => backup.includes('package.json.bak-')));
    const second = installToProfile(target, env);
    assert.equal(second.status, 'already');
    assert.match(fs.readFileSync(second.paths.patchPath, 'utf8'), /WIKIJS_WRITE: "1"/, 'install без флага сохраняет включённую запись');
    const third = installToProfile({ ...target, write: false }, env);
    assert.equal(third.status, 'updated');
    const text = fs.readFileSync(third.paths.patchPath, 'utf8');
    assert.equal(text.includes('WIKIJS_WRITE'), false);
    assert.match(text, /agent-default-model/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('removeManagedBlock: удаляет только управляемый блок и один маркер — ошибка', () => {
  const withBlock = upsertManagedBlock(OTHER, buildManagedBlock(target)).text;
  const removed = removeManagedBlock(withBlock);
  assert.equal(removed.removed, true);
  assert.equal(removed.text.includes('mcp-server-wikijs'), false);
  assert.match(removed.text, /agent-default-model/);
  assert.equal(isRegistered(removed.text), false);

  assert.throws(() => removeManagedBlock(`${OTHER}${MANAGED_BEGIN}\n`), /один маркер/);
});

test('buildManagedBlock: HTTP-транспорт даёт streamable-http с Bearer из файла, без команды и без значения токена', () => {
  const block = buildManagedBlock({
    ...target,
    transport: 'http',
    httpUrl: 'https://mcp.example.test:8790/mcp',
    httpTokenFile: 'C:\\app\\secrets\\wikijs-agent-memory-http.token',
  });
  assert.match(block, /^        transport: streamable-http$/m);
  assert.match(block, /^        url: "https:\/\/mcp\.example\.test:8790\/mcp"$/m);
  assert.match(block, /^          Authorization: !!js "/m);
  assert.match(block, /readFileSync\('C:\/app\/secrets\/wikijs-agent-memory-http\.token', 'utf8'\)\.trim\(\)/);
  assert.equal(block.includes('command:'), false);
  assert.equal(block.includes('args:'), false);
  assert.equal(block.includes('WIKIJS_WRITE'), false);
  assert.equal(block.includes('Bearer '), true, 'в патче только выражение, а не готовое значение заголовка');
  assert.equal(block.includes('Bearer ey'), false);
});

test('buildManagedBlock: HTTP-выражение Authorization читает токен из файла и работает в Node', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wikijs-http-target-'));
  try {
    const file = path.join(dir, 'http.token');
    const dummyBearer = ['unit', 'http', 'bearer', '0123456789'].join('-');
    fs.writeFileSync(file, dummyBearer + '\n', 'utf8');
    const block = buildManagedBlock({ ...target, transport: 'http', httpUrl: 'http://127.0.0.1:8790/mcp', httpTokenFile: file });
    const line = block.split('\n').find((item) => item.includes('Authorization: !!js '));
    assert.ok(line !== undefined);
    const expression = JSON.parse(line.slice(line.indexOf('!!js ') + 5));
    const header = new Function('process', `return (${expression});`)(process);
    assert.equal(header, 'Bearer ' + dummyBearer);
    assert.throws(() => buildManagedBlock({ ...target, transport: 'http', httpUrl: '   ', httpTokenFile: file }), /нужен URL/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('installToProfile: переключение stdio → HTTP → stdio сохраняет чужой патч и делает бэкапы', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wikijs-setup-http-'));
  const profileDir = path.join(dir, 'profiles', 'desktop');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), OTHER, 'utf8');
  fs.writeFileSync(path.join(profileDir, 'package.json'), '{"name":"test"}\n', 'utf8');
  const env = { DSH_HOME: dir, DSH_PROFILE: 'desktop' };
  const httpTarget = {
    ...target,
    transport: 'http',
    httpUrl: 'http://127.0.0.1:8790/mcp',
    httpTokenFile: 'C:\\app\\secrets\\wikijs-agent-memory-http.token',
  };
  try {
    const local = installToProfile({ ...target, write: true }, env);
    assert.equal(local.status, 'installed');
    assert.match(fs.readFileSync(local.paths.patchPath, 'utf8'), /transport: stdio/);

    const remote = installToProfile(httpTarget, env);
    assert.equal(remote.status, 'updated');
    assert.ok(remote.backups.some((backup) => backup.includes('cordis.patch.yml.bak-')));
    const text = fs.readFileSync(remote.paths.patchPath, 'utf8');
    assert.match(text, /agent-default-model/);
    assert.match(text, /transport: streamable-http/);
    assert.match(text, /url: "http:\/\/127\.0\.0\.1:8790\/mcp"/);
    assert.equal(text.includes('transport: stdio'), false);
    assert.equal(text.includes('WIKIJS_WRITE'), false, 'у HTTP-подключения режим задаёт сервер, а не клиент');
    assert.equal(text.match(/mcp-server-wikijs/g).length, 1);

    const repeated = installToProfile(httpTarget, env);
    assert.equal(repeated.status, 'already');
    assert.deepEqual(repeated.backups, []);

    const back = installToProfile({ ...target, write: true }, env);
    assert.equal(back.status, 'updated');
    const restored = fs.readFileSync(back.paths.patchPath, 'utf8');
    assert.match(restored, /transport: stdio/);
    assert.match(restored, /WIKIJS_WRITE: "1"/);
    assert.equal(restored.includes('streamable-http'), false);
    assert.equal(restored.includes('Authorization: !!js'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveProfilePaths: профиль из окружения и путь патча', () => {
  const paths = resolveProfilePaths({ DSH_HOME: 'C:/dsh-home', DSH_PROFILE: 'my-profile' });
  assert.equal(paths.profile, 'my-profile');
  assert.equal(paths.patchPath.replaceAll('\\', '/'), 'C:/dsh-home/profiles/my-profile/cordis.patch.yml');
  assert.equal(paths.packagePath.replaceAll('\\', '/'), 'C:/dsh-home/profiles/my-profile/package.json');
  const defaults = resolveProfilePaths({});
  assert.equal(defaults.profile, 'desktop');
  assert.match(defaults.patchPath.replaceAll('\\', '/'), /\/\.dsh\/profiles\/desktop\/cordis\.patch\.yml$/);
});

test('analyzeAces: широкие принципалы отделяются от текущего пользователя, SYSTEM и Администраторов', () => {
  const aces = [
    { sid: 'S-1-5-21-100', allow: true, rights: 'FullControl' },
    { sid: 'S-1-5-18', allow: true, rights: 'FullControl' },
    { sid: 'S-1-5-32-544', allow: true, rights: 'FullControl' },
    { sid: 'S-1-5-11', allow: true, rights: 'Modify' },
    { sid: 'S-1-5-32-545', allow: true, rights: 'ReadAndExecute' },
    { sid: 'S-1-5-11', allow: false, rights: 'Read' },
  ];
  assert.deepEqual(analyzeAces('S-1-5-21-100', aces), ['S-1-5-11', 'S-1-5-32-545']);
  assert.deepEqual(analyzeAces('S-1-5-21-100', aces.slice(0, 3)), []);
  assert.deepEqual(analyzeAces(undefined, [{ sid: 'S-1-5-11', allow: true, rights: 'Read' }]), ['S-1-5-11']);
});

test('hardenFile: повторный вызов на уже ужесточённом файле не меняет ACL и не бросает', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wikijs-agent-memory-acl-'));
  const file = path.join(dir, 'token-copy.txt');
  fs.writeFileSync(file, 'placeholder');
  try {
    execFileSync('icacls', [file, '/grant', '*S-1-1-0:(R)'], { windowsHide: true });
    const initial = inspectFileSecurity(file);
    assert.ok(initial.broadSids.length > 0, `исходный файл должен быть читаем Everyone: ${JSON.stringify(initial)}`);

    const first = hardenFile(file);
    assert.equal(first.changed, true);
    assert.deepEqual(first.after.broadSids, []);

    const second = hardenFile(file);
    assert.equal(second.changed, false);
    assert.deepEqual(second.after.broadSids, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
