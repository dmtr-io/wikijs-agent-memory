#!/usr/bin/env node
/** Запуск HTTP-сервера MCP из планировщика Windows: запись, доступ из локальной сети и лог в файл без cmd.exe. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHttpServerProcess } from './http.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG_FILE = path.join(ROOT, 'logs', 'http-service.log');

function installFileLogging(): void {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  const write = (level: string, args: readonly unknown[]): void => {
    const text = args.map((item) => (item instanceof Error ? item.stack ?? item.message : String(item))).join(' ');
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${level}${text}\n`, 'utf8');
  };
  console.log = (...args: unknown[]): void => write('', args);
  console.error = (...args: unknown[]): void => write('ERROR ', args);
}

async function main(): Promise<void> {
  process.env.WIKIJS_WRITE = '1';
  process.env.WIKIJS_HTTP_HOST = '0.0.0.0';
  process.env.WIKIJS_HTTP_PORT = '8790';
  installFileLogging();
  console.log('запуск wikijs-agent-memory-http в режиме сервиса (запись, 0.0.0.0:8790)');
  try {
    await runHttpServerProcess();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

void main();
