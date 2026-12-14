/**
 * Замер скорости на живой Wiki.js. Адрес и токен берутся из окружения (WIKIJS_URL,
 * WIKIJS_TOKEN или WIKIJS_TOKEN_FILE) либо из настроек по умолчанию; значение токена не печатается.
 * Поисковый запрос можно задать через WIKIJS_BENCH_QUERY. Запуск: npm run bench
 */
import { loadConfig } from '../dist/config.js';
import { WikiClient } from '../dist/wiki.js';

const config = loadConfig({ ...process.env, WIKIJS_CACHE_TTL_MS: '60000' });
const client = new WikiClient({ config });

async function measure(label, fn) {
  const started = performance.now();
  const value = await fn();
  const ms = performance.now() - started;
  console.log(`${label.padEnd(34)} ${ms.toFixed(1)} мс`);
  return value;
}

const pages = await measure('список страниц (холодный)', () => client.listPages());
console.log(`  страниц: ${pages.length}`);
const query = process.env.WIKIJS_BENCH_QUERY?.trim() || 'wiki';
await measure('поиск (холодный, тексты)', () => client.search(query, { limit: 5 }));
await measure('поиск (тёплый)', () => client.search(query, { limit: 5 }));
const target = pages.find((page) => page.isPublished) ?? pages[0];
if (target) {
  await measure('чтение страницы по пути', () => client.readByPath(target.path));
} else {
  console.log('чтение страницы пропущено: в вики нет страниц');
}

const fresh = new WikiClient({ config });
await measure('прогрев нового процесса', () => fresh.warm());
await measure('поиск после прогрева', () => fresh.search(query, { limit: 5 }));
