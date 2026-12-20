#!/usr/bin/env node
/** HTTP-транспорт MCP (Streamable HTTP): один сервер для DSH и других устройств в локальной сети. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebStandardStreamableHTTPServerTransport, type McpServer } from '@modelcontextprotocol/server';
import { loadConfig, SERVER_NAME, SERVER_VERSION, type ServerConfig } from './config.js';
import { createWikiServer } from './index.js';
import { WikiClient } from './wiki.js';

export const MCP_PATH = '/mcp';
export const HEALTH_PATH = '/health';
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const DEFAULT_SESSION_IDLE_MS = 30 * 60_000;
const MAX_SESSIONS = 100;

export interface HttpServerOptions {
  readonly client: WikiClient;
  readonly config: ServerConfig;
  /** Bearer-токен; в лог и ответы не попадает. */
  readonly token: string;
  readonly host?: string;
  readonly port?: number;
  readonly sessionIdleMs?: number;
}

export interface RunningHttpServer {
  readonly server: http.Server;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  /** Все адреса для подключения: при bind на 0.0.0.0 — loopback и IPv4-адреса интерфейсов. */
  readonly urls: readonly string[];
  close(): Promise<void>;
}

interface Session {
  readonly server: McpServer;
  readonly transport: WebStandardStreamableHTTPServerTransport;
  lastUsed: number;
}

function tokensEqual(expected: string, provided: string | undefined): boolean {
  if (provided === undefined) return false;
  const left = crypto.createHash('sha256').update(expected).digest();
  const right = crypto.createHash('sha256').update(provided).digest();
  return crypto.timingSafeEqual(left, right);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(text);
}

function rpcError(res: http.ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}): void {
  sendJson(res, status, { jsonrpc: '2.0', error: { code, message }, id: null }, headers);
}

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('Request body too large') as Error & { statusCode?: number };
      error.statusCode = 413;
      throw error;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function toWebRequest(req: http.IncomingMessage): Promise<Request> {
  const host = typeof req.headers.host === 'string' && req.headers.host !== '' ? req.headers.host : 'localhost';
  const url = new URL(req.url ?? '/', `http://${host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === 'connection' || lower === 'transfer-encoding' || lower === 'keep-alive' || lower === 'upgrade') continue;
    if (Array.isArray(value)) for (const item of value) headers.append(key, item);
    else headers.append(key, value);
  }
  const method = (req.method ?? 'GET').toUpperCase();
  const init: RequestInit = { method, headers };
  if (method !== 'GET' && method !== 'HEAD') init.body = (await readBody(req)) as unknown as BodyInit;
  return new Request(url, init);
}

async function pipeWebResponse(res: http.ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  if (response.statusText !== '') res.statusMessage = response.statusText;
  response.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === 'transfer-encoding' || lower === 'connection' || lower === 'keep-alive') return;
    res.setHeader(key, value);
  });
  if (response.body === null) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  const onClose = (): void => { void reader.cancel().catch(() => undefined); };
  res.once('close', onClose);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value !== undefined && !res.write(Buffer.from(value))) {
        await new Promise<void>((resolve) => res.once('drain', resolve));
      }
    }
    if (!res.writableEnded) res.end();
  } catch {
    if (!res.writableEnded) res.end();
  } finally {
    res.off('close', onClose);
    try { reader.releaseLock(); } catch { /* reader already closed */ }
  }
}

function urlHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function listeningUrls(host: string, port: number): string[] {
  if (host === '0.0.0.0' || host === '::') {
    const urls = [`http://127.0.0.1:${port}${MCP_PATH}`];
    for (const addresses of Object.values(os.networkInterfaces())) {
      for (const address of addresses ?? []) {
        if (address.family === 'IPv4' && !address.internal) urls.push(`http://${address.address}:${port}${MCP_PATH}`);
      }
    }
    return [...new Set(urls)];
  }
  return [`http://${urlHost(host)}:${port}${MCP_PATH}`];
}

export async function startHttpServer(options: HttpServerOptions): Promise<RunningHttpServer> {
  const host = options.host ?? options.config.httpHost;
  const requestedPort = options.port ?? options.config.httpPort;
  const token = options.token.trim();
  if (token.length < 16) throw new Error('HTTP-токен пуст или короче 16 символов.');
  const idleMs = options.sessionIdleMs ?? DEFAULT_SESSION_IDLE_MS;
  const sessions = new Map<string, Session>();

  const createSession = async (): Promise<Session> => {
    let stored: Session | undefined;
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      enableJsonResponse: true,
      onsessioninitialized: (sessionId) => {
        if (stored !== undefined) {
          stored.lastUsed = Date.now();
          sessions.set(sessionId, stored);
        }
      },
      onsessionclosed: (sessionId) => { sessions.delete(sessionId); },
    });
    const mcpServer = createWikiServer(options.client, options.config);
    const session: Session = { server: mcpServer, transport, lastUsed: Date.now() };
    stored = session;
    transport.onclose = () => { if (transport.sessionId !== undefined) sessions.delete(transport.sessionId); };
    await mcpServer.connect(transport);
    return session;
  };

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const hostHeader = typeof req.headers.host === 'string' && req.headers.host !== '' ? req.headers.host : 'localhost';
        const url = new URL(req.url ?? '/', `http://${hostHeader}`);
        if (url.pathname === HEALTH_PATH) {
          if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
            sendJson(res, 405, { error: 'method not allowed' });
            return;
          }
          sendJson(res, 200, {
            status: 'ok', name: SERVER_NAME, version: SERVER_VERSION, transport: 'streamable-http',
            mode: options.config.writeEnabled ? 'write' : 'readonly', auth: 'bearer', sessions: sessions.size,
          });
          return;
        }
        if (url.pathname !== MCP_PATH) {
          sendJson(res, 404, { error: 'not found' });
          return;
        }
        const authHeader = req.headers.authorization;
        const match = typeof authHeader === 'string' ? /^Bearer\s+(.+)$/iu.exec(authHeader.trim()) : null;
        if (!tokensEqual(token, match?.[1])) {
          rpcError(res, 401, -32001, 'Unauthorized: требуется Authorization: Bearer <token>', { 'WWW-Authenticate': 'Bearer realm="wikijs-agent-memory"' });
          return;
        }
        const method = (req.method ?? 'GET').toUpperCase();
        if (method !== 'POST' && method !== 'GET' && method !== 'DELETE') {
          rpcError(res, 405, -32600, 'Method not allowed');
          return;
        }
        const rawSession = req.headers['mcp-session-id'];
        const sessionId = Array.isArray(rawSession) ? rawSession[0] : rawSession;
        let session: Session | undefined;
        if (sessionId !== undefined && sessionId !== '') {
          session = sessions.get(sessionId);
          if (session === undefined) {
            rpcError(res, 404, -32001, 'Session not found');
            return;
          }
          session.lastUsed = Date.now();
        } else if (method === 'POST') {
          if (sessions.size >= MAX_SESSIONS) {
            rpcError(res, 503, -32000, 'Too many sessions');
            return;
          }
          session = await createSession();
        } else {
          rpcError(res, 400, -32600, 'Mcp-Session-Id header is required');
          return;
        }
        const webRequest = await toWebRequest(req);
        const webResponse = await session.transport.handleRequest(webRequest);
        await pipeWebResponse(res, webResponse);
      } catch (error) {
        const status = typeof (error as { statusCode?: unknown } | null)?.statusCode === 'number'
          ? (error as { statusCode: number }).statusCode : 500;
        if (!res.headersSent) {
          rpcError(res, status, status === 413 ? -32600 : -32603, status === 413 ? 'Request body too large' : 'Internal server error');
        } else if (!res.writableEnded) {
          res.end();
        }
        if (status === 500) console.error(`[${SERVER_NAME}-http] ошибка запроса: ${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  });

  let cleanupTimer: NodeJS.Timeout | undefined;
  if (idleMs > 0) {
    cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [sessionId, session] of sessions) {
        if (now - session.lastUsed <= idleMs) continue;
        sessions.delete(sessionId);
        void session.transport.close().catch(() => undefined);
        void session.server.close().catch(() => undefined);
      }
    }, Math.min(60_000, Math.max(1_000, Math.floor(idleMs / 2))));
    cleanupTimer.unref();
  }

  let boundPort = requestedPort;
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once('error', onError);
    server.listen(requestedPort, host, () => {
      server.off('error', onError);
      const address = server.address();
      if (address !== null && typeof address === 'object') boundPort = address.port;
      resolve();
    });
  });

  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const urls = listeningUrls(host, boundPort);
  return {
    server,
    host,
    port: boundPort,
    url: `http://${urlHost(displayHost)}:${boundPort}${MCP_PATH}`,
    urls,
    async close(): Promise<void> {
      if (cleanupTimer !== undefined) clearInterval(cleanupTimer);
      for (const session of sessions.values()) {
        try { await session.transport.close(); } catch { /* уже закрыта */ }
        try { await session.server.close(); } catch { /* уже закрыт */ }
      }
      sessions.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections?.();
      });
    },
  };
}

export function readHttpToken(config: ServerConfig): string {
  let token: string;
  try {
    token = fs.readFileSync(config.httpTokenFile, 'utf8').replace(/^\uFEFF/u, '').trim();
  } catch (error) {
    throw new Error(`Не прочитать файл токена HTTP (${config.httpTokenFile}): ${error instanceof Error ? error.message : String(error)}. Создайте токен: node dist/cli.js http-token`);
  }
  if (token.length < 16) throw new Error(`Токен HTTP в ${config.httpTokenFile} пуст или короче 16 символов. Создайте новый: node dist/cli.js http-token`);
  return token;
}

export async function runHttpServerProcess(): Promise<void> {
  const config = loadConfig(process.env);
  const token = readHttpToken(config);
  const client = new WikiClient({ config });
  const running = await startHttpServer({ client, config, token });
  console.log(`[${SERVER_NAME}-http] ${SERVER_VERSION} слушает ${running.url} (bind ${config.httpHost}:${running.port}, `
    + `режим ${config.writeEnabled ? 'чтение и запись' : 'только чтение'}, локаль ${config.locale})`);
  for (const url of running.urls) {
    if (url !== running.url) console.log(`[${SERVER_NAME}-http] адрес для других устройств: ${url}`);
  }
  if (config.writeEnabled && (config.httpHost === '0.0.0.0' || config.httpHost === '::')) {
    console.log(`[${SERVER_NAME}-http] внимание: запись включена, а сервер доступен по сети без TLS — Bearer-токен и трафик идут открыто`);
  }
  if (config.prefetch) {
    void client.warm().catch((error: unknown) => {
      if (config.debug) console.error(`[${SERVER_NAME}-http] прогрев кэша не удался: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    console.log(`[${SERVER_NAME}-http] получен сигнал ${signal}, остановка`);
    void running.close().finally(() => {
      console.log(`[${SERVER_NAME}-http] сервер остановлен`);
      process.exitCode = 0;
    });
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) {
    process.on(signal, () => shutdown(signal));
  }
}

function launchedDirectly(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return path.resolve(entry).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  } catch {
    return false;
  }
}

if (launchedDirectly()) {
  runHttpServerProcess().catch((error: unknown) => {
    console.error(`[${SERVER_NAME}-http] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
