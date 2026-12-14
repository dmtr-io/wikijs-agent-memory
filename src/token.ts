/** Чтение токена Wiki.js. Значение никогда не попадает в логи, ошибки и результаты инструментов. */
import fs from 'node:fs';

export interface TokenSource {
  /** Явное значение из окружения (DSH передаёт так секрет из credentials). */
  readonly tokenFromEnv: string | undefined;
  /** Путь к файлу проекта с токеном. */
  readonly tokenFile: string;
}

export class TokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenError';
  }
}

/**
 * WIKIJS_TOKEN важнее файла: так DSH управляет секретом через credentials.
 * Без него токен читается из файла проекта при каждом запросе — ротация подхватывается без перезапуска.
 */
export function resolveToken(source: TokenSource, readFile: (file: string) => string = (file) => fs.readFileSync(file, 'utf8')): string {
  if (source.tokenFromEnv !== undefined && source.tokenFromEnv.trim() !== '') return source.tokenFromEnv.trim();
  let raw: string;
  try {
    raw = readFile(source.tokenFile);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const reason = code === 'ENOENT' ? 'файл не найден' : (code ?? 'ошибка чтения');
    throw new TokenError(
      `Токен Wiki.js не прочитан: ${reason}. Ожидается файл ${source.tokenFile} либо переменная окружения WIKIJS_TOKEN.`,
    );
  }
  const token = raw.replace(/^\uFEFF/u, '').trim();
  if (token === '') {
    throw new TokenError(`Токен Wiki.js пуст: файл ${source.tokenFile}.`);
  }
  return token;
}

/** Заменить случайно попавшее в текст значение токена. */
export function redact(text: string, token: string | undefined): string {
  if (!token) return text;
  return token.length >= 4 ? text.replaceAll(token, '[redacted]') : text;
}
