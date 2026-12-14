/** Чистые функции поиска, дерева и форматирования: без сети, легко тестируются. */

export interface PageMeta {
  readonly id: number;
  readonly path: string;
  readonly title: string;
  readonly description: string;
  readonly locale: string;
  readonly isPublished: boolean;
  readonly updatedAt: string;
  readonly tags: readonly string[];
}

export interface FullPage extends PageMeta {
  readonly content: string;
}

export interface SearchHit {
  readonly id: number;
  readonly path: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly score: number;
  readonly matchedIn: readonly string[];
  /** Сколько слов запроса (после стемминга) нашлось на странице. */
  readonly matchedTerms: number;
  readonly snippets: readonly string[];
}

export interface SearchOutcome {
  readonly totalMatched: number;
  readonly returned: number;
  /** С какого места в отсортированной выдаче начинается эта порция. */
  readonly offset: number;
  /** Слова запроса, участвовавшие в поиске (без стоп-слов). */
  readonly terms: readonly string[];
  /** Сколько найденных страниц содержат все слова запроса. */
  readonly allTermsMatched: number;
  readonly results: readonly SearchHit[];
  /** Похожие слова из текстов вики, если по запросу ничего не нашлось. */
  readonly suggestions: readonly string[];
  /** Синонимы, подключённые запасным поиском, например «бэкап → backup». */
  readonly synonymsUsed: readonly string[];
}

/** Путь Wiki.js без ведущих/замыкающих слэшей и двойных слэшей. */
export function normalizePath(input: string): string {
  return input.trim().replace(/^\/+|\/+$/gu, '').replace(/\/{2,}/gu, '/');
}

/**
 * Формы числительного: 1 страница, 2 страницы, 5 страниц.
 * `count` приводится к целому по модулю, поэтому «-1» и «1.9» дают форму для одного.
 */
export function pluralRu(count: number, one: string, few: string, many: string): string {
  const n = Math.abs(Math.trunc(count));
  const tail10 = n % 10;
  const tail100 = n % 100;
  if (tail10 === 1 && tail100 !== 11) return one;
  if (tail10 >= 2 && tail10 <= 4 && (tail100 < 10 || tail100 >= 20)) return few;
  return many;
}

/** Частые служебные слова русских и английских запросов: на выдачу не влияют. */
const STOP_WORDS = new Set([
  'и', 'в', 'во', 'на', 'по', 'с', 'со', 'к', 'ко', 'у', 'о', 'об', 'от', 'до', 'за', 'из', 'для', 'без', 'при', 'про', 'над', 'под', 'через', 'между',
  'а', 'но', 'да', 'же', 'ли', 'бы', 'не', 'ни', 'то', 'это', 'этот', 'эта', 'эти', 'тот', 'та', 'те',
  'как', 'так', 'что', 'чем', 'чего', 'кто', 'где', 'когда', 'куда', 'откуда', 'зачем', 'почему', 'какой', 'какая', 'какое', 'какие',
  'который', 'которая', 'которое', 'которые', 'мой', 'моя', 'мои', 'наш', 'наша', 'наше', 'наши', 'ваш', 'ваша', 'ваше', 'ваши',
  'его', 'её', 'их', 'свой', 'своя', 'своё', 'свои', 'я', 'ты', 'он', 'она', 'оно', 'они', 'мы', 'вы', 'меня', 'тебя', 'него', 'неё', 'них', 'нас', 'вас',
  'мне', 'тебе', 'ему', 'ней', 'нам', 'вам', 'им', 'нет', 'есть', 'уже', 'еще', 'ещё', 'или', 'если', 'чтобы', 'только', 'можно', 'нужно', 'надо',
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is', 'are', 'how', 'what', 'where', 'with', 'from', 'by', 'at', 'it', 'this', 'that', 'be', 'can', 'do', 'does',
]);

/**
 * Окончания для лёгкого стемминга русских слов: падежные формы, инфинитивы и причастия.
 * Длинные окончания проверяются раньше коротких.
 */
const RU_ENDINGS = [
  'ироваться', 'ировались', 'ировалась', 'ировался', 'ировало', 'ирована', 'ировано', 'ированы', 'ировали',
  'ировала', 'ировал', 'ировать', 'ирующий', 'ирующая', 'ирующее', 'ирующие', 'ирующих', 'ирующего', 'ирующей',
  'ируем', 'ирует', 'ируют', 'ируя', 'ируется', 'ируются',
  'аться', 'яться', 'иться', 'еться', 'уться', 'ыться', 'ться', 'овать', 'евать', 'ивать', 'ывать',
  'ающий', 'яющий', 'ующий', 'ющий', 'ающая', 'яющая', 'ущая', 'ющая', 'ающие', 'яющие', 'ущие', 'ющие',
  'ать', 'ять', 'ить', 'еть', 'уть', 'ыть', 'оть', 'ти', 'чь',
  'иями', 'ями', 'ами', 'ого', 'его', 'ому', 'ему', 'ыми', 'ими', 'ых', 'их', 'ия', 'ии', 'ию', 'ую', 'юю',
  'ая', 'яя', 'ое', 'ее', 'ые', 'ие', 'ов', 'ев', 'ей', 'ой', 'ый', 'ий', 'ом', 'ем', 'ам', 'ям', 'ах', 'ях',
  'а', 'я', 'о', 'е', 'ы', 'и', 'у', 'ю', 'ь', 'й',
]
  .sort((a, b) => b.length - a.length);

/**
 * Стемминг запроса, а не текста: укорачиваем слово запроса до общей основы,
 * чтобы «бэкапа» находил «бэкап», а «резервного» — «резервное».
 */
export function stemTerm(word: string): string {
  const normalized = word.toLowerCase().replace(/ё/gu, 'е');
  if (normalized.length >= 5 && /^[а-я]+$/u.test(normalized)) {
    for (const ending of RU_ENDINGS) {
      if (normalized.endsWith(ending)) {
        const stem = normalized.slice(0, -ending.length);
        if (stem.length >= 3) return stem;
        break;
      }
    }
    return normalized;
  }
  if (/^[a-z]+$/u.test(normalized) && normalized.length >= 4) {
    if (normalized.endsWith('ies') && normalized.length > 4) return `${normalized.slice(0, -3)}y`;
    if (/(?:ses|xes|zes|ches|shes)$/u.test(normalized)) return normalized.slice(0, -2);
    if (normalized.endsWith('s') && !normalized.endsWith('ss')) return normalized.slice(0, -1);
  }
  return normalized;
}

/** Слова запроса: нижний регистр, без краевой пунктуации, без повторов и стоп-слов. */
export function splitTerms(query: string): string[] {
  const raw: string[] = [];
  const seen = new Set<string>();
  for (const piece of query.toLowerCase().split(/\s+/u)) {
    const token = piece.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (token === '' || seen.has(token)) continue;
    seen.add(token);
    raw.push(token);
  }
  const meaningful = raw.filter((token) => !STOP_WORDS.has(token));
  return meaningful.length > 0 ? meaningful : raw;
}

function countOccurrences(haystack: string, needle: string, stopAfter: number): number {
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return count;
    count += 1;
    if (count >= stopAfter) return count;
    from = at + needle.length;
  }
}

/** Нижний регистр и ё→е без изменения длины строки: позиции совпадений годятся для нарезки оригинала. */
function normSearch(text: string): string {
  return text.toLowerCase().replace(/ё/gu, 'е');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

interface QueryTerm {
  readonly label: string;
  /** Основы слов: по ним ищутся совпадения и строятся сниппеты. */
  readonly needles: readonly string[];
  /** Точная фраза как регулярное выражение по нормализованному тексту; у одиночного слова null. */
  readonly phrase: RegExp | null;
}

interface RawQueryToken {
  readonly text: string;
  readonly quoted: boolean;
  readonly negated: boolean;
  readonly bar: boolean;
}

interface ParsedQuery {
  readonly alternatives: readonly (readonly QueryTerm[])[];
  readonly excluded: readonly QueryTerm[];
  readonly tags: readonly string[];
  readonly paths: readonly string[];
  readonly terms: readonly string[];
}

/** Синонимы для запасного поиска: подключаются, только когда по исходным словам ничего не нашлось. */
const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  'бэкап': ['backup', 'резервное копирование', 'резервная копия'],
  'backup': ['бэкап', 'резервное копирование'],
  'dsh': ['deepseek harness'],
  'deepseek': ['dsh'],
  'вики': ['wikijs', 'wiki.js'],
  'postgres': ['postgresql'],
  'postgresql': ['postgres'],
};

function synonymsFor(label: string): readonly string[] | undefined {
  return SYNONYMS[label] ?? SYNONYMS[stemTerm(label)];
}

function tokenizeQuery(query: string): RawQueryToken[] {
  const tokens: RawQueryToken[] = [];
  let index = 0;
  while (index < query.length) {
    const ch = query[index] ?? '';
    if (/\s/u.test(ch)) { index += 1; continue; }
    if (ch === '|') { tokens.push({ text: '|', quoted: false, negated: false, bar: true }); index += 1; continue; }
    let negated = false;
    if (ch === '-' && index + 1 < query.length && !/\s/u.test(query[index + 1] ?? '')) { negated = true; index += 1; }
    const first = query[index] ?? '';
    if (first === '"' || first === '«' || first === '“') {
      const closing = first === '«' ? '»' : first === '“' ? '”' : '"';
      let cursor = index + 1;
      let buffer = '';
      while (cursor < query.length && query[cursor] !== closing) { buffer += query[cursor]; cursor += 1; }
      tokens.push({ text: buffer, quoted: true, negated, bar: false });
      index = cursor < query.length ? cursor + 1 : cursor;
      continue;
    }
    let cursor = index;
    let buffer = '';
    while (cursor < query.length && !/\s/u.test(query[cursor] ?? '') && query[cursor] !== '|') { buffer += query[cursor]; cursor += 1; }
    tokens.push({ text: buffer, quoted: false, negated, bar: false });
    index = cursor;
  }
  return tokens;
}

function wordTerm(label: string): QueryTerm {
  return { label, needles: [stemTerm(label)], phrase: null };
}

function phraseTerm(words: readonly string[]): QueryTerm {
  const label = words.join(' ');
  if (words.length === 1) return wordTerm(label);
  return {
    label,
    needles: words.map((word) => stemTerm(word)),
    phrase: new RegExp(`(?<![\\p{L}\\p{N}])${words.map(escapeRegExp).join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}])`, 'u'),
  };
}

/**
 * Разбор запроса: слова (все обязательны), точная фраза в кавычках, `OR` или `|` между вариантами,
 * исключение слов и фраз через `-`, фильтры `tag:значение` и `path:префикс`.
 */
function parseSearchQuery(query: string): ParsedQuery {
  const tokens = tokenizeQuery(query);
  const alternatives: QueryTerm[][] = [];
  const excluded: QueryTerm[] = [];
  const tags: string[] = [];
  const paths: string[] = [];
  let current: Array<{ term: QueryTerm; keep: boolean }> = [];
  const flush = (): void => {
    if (current.length === 0) return;
    const kept = current.filter((item) => item.keep).map((item) => item.term);
    const chosen = kept.length > 0 ? kept : current.map((item) => item.term);
    alternatives.push(chosen);
    current = [];
  };
  for (const token of tokens) {
    if (token.bar || (!token.quoted && token.text === 'OR')) { flush(); continue; }
    const raw = token.text.trim();
    if (raw === '') continue;
    if (token.quoted) {
      const words = normSearch(raw).split(/\s+/u)
        .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
        .filter((word) => word !== '');
      if (words.length === 0) continue;
      const term = phraseTerm(words);
      if (token.negated) excluded.push(term);
      else current.push({ term, keep: true });
      continue;
    }
    if (!token.negated && /^tag:/iu.test(raw)) {
      const value = normSearch(raw.slice(4).trim());
      if (value !== '') tags.push(value);
      continue;
    }
    if (!token.negated && /^path:/iu.test(raw)) {
      const value = normalizePath(normSearch(raw.slice(5)));
      if (value !== '') paths.push(value);
      continue;
    }
    const cleaned = normSearch(raw).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (cleaned === '') continue;
    const term = wordTerm(cleaned);
    if (token.negated) excluded.push(term);
    else current.push({ term, keep: !STOP_WORDS.has(cleaned) });
  }
  flush();
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const alternative of alternatives) {
    for (const term of alternative) {
      if (!seen.has(term.label)) { seen.add(term.label); terms.push(term.label); }
    }
  }
  return { alternatives, excluded, tags, paths, terms };
}

interface PreparedPage {
  readonly page: FullPage;
  readonly original: string;
  readonly content: string;
  readonly title: string;
  readonly path: string;
  readonly description: string;
  readonly tags: string;
  readonly length: number;
}

function preparePage(page: FullPage): PreparedPage {
  const content = normSearch(page.content);
  return {
    page,
    original: page.content,
    content,
    title: normSearch(page.title),
    path: normSearch(page.path),
    description: normSearch(page.description),
    tags: normSearch(page.tags.join(' ')),
    length: Math.max(1, content.length),
  };
}

interface TermMatch {
  readonly matched: boolean;
  readonly score: number;
  readonly fields: ReadonlySet<string>;
  readonly snippets: readonly { readonly start: number; readonly end: number }[];
}

interface CorpusStats {
  readonly idf: ReadonlyMap<string, number>;
  readonly averageLength: number;
}

const BM25_K1 = 1.2;
const BM25_B = 0.75;

function corpusStats(prepared: readonly PreparedPage[], terms: readonly QueryTerm[]): CorpusStats {
  const idf = new Map<string, number>();
  const needles = new Set<string>();
  for (const term of terms) for (const needle of term.needles) needles.add(needle);
  const total = prepared.length;
  for (const needle of needles) {
    let df = 0;
    for (const item of prepared) {
      if (item.title.includes(needle) || item.path.includes(needle) || item.tags.includes(needle)
        || item.description.includes(needle) || item.content.includes(needle)) df += 1;
    }
    idf.set(needle, Math.log(1 + (total - df + 0.5) / (df + 0.5)));
  }
  const averageLength = total === 0 ? 1 : prepared.reduce((sum, item) => sum + item.length, 0) / total;
  return { idf, averageLength: Math.max(1, averageLength) };
}

function matchTerm(item: PreparedPage, term: QueryTerm, stats: CorpusStats): TermMatch {
  const fields = new Set<string>();
  const spans: Array<{ start: number; end: number }> = [];
  let score = 0;
  if (term.phrase !== null) {
    const phrase = term.phrase;
    let matched = false;
    const hit = (text: string, weight: number, field: string): void => {
      const found = phrase.exec(text);
      if (found === null) return;
      matched = true;
      fields.add(field);
      score += weight;
      if (field === 'content' && spans.length < 3) spans.push({ start: found.index, end: found.index + found[0].length });
    };
    hit(item.title, 8, 'title');
    hit(item.path, 2, 'path');
    hit(item.tags, 2, 'tags');
    hit(item.description, 2, 'description');
    hit(item.content, 5, 'content');
    return { matched, score, fields, snippets: spans };
  }
  let matched = false;
  const contentNeedleHits: string[] = [];
  for (const needle of term.needles) {
    const weight = stats.idf.get(needle) ?? 0;
    const fieldHit = (text: string, field: string, boost: number): void => {
      if (text.includes(needle)) { matched = true; fields.add(field); score += weight * boost; }
    };
    fieldHit(item.title, 'title', 4);
    fieldHit(item.path, 'path', 1.5);
    fieldHit(item.tags, 'tags', 1.5);
    fieldHit(item.description, 'description', 1.2);
    const tf = countOccurrences(item.content, needle, 30);
    if (tf > 0) {
      matched = true;
      fields.add('content');
      contentNeedleHits.push(needle);
      const bm25 = (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + BM25_B * (item.length / stats.averageLength)));
      score += weight * bm25;
    }
  }
  if (contentNeedleHits.length > 0) {
    const first = contentNeedleHits[0] ?? '';
    const at = item.content.indexOf(first);
    if (at >= 0) spans.push({ start: at, end: at + first.length });
  }
  return { matched, score, fields, snippets: spans };
}

interface ScoredHit extends SearchHit {
  readonly full: boolean;
}

interface RunResult {
  readonly hits: readonly ScoredHit[];
  readonly allFull: number;
  readonly terms: readonly string[];
  readonly hadPositive: boolean;
}

function runParsedQuery(pages: readonly FullPage[], parsed: ParsedQuery, extraAlternatives: readonly QueryTerm[][]): RunResult {
  const terms: readonly string[] = parsed.terms;
  const prepared = pages.map(preparePage);
  const allTerms = [...parsed.alternatives.flat(), ...extraAlternatives.flat(), ...parsed.excluded];
  const stats = corpusStats(prepared, allTerms);
  const alternatives = [...parsed.alternatives, ...extraAlternatives].filter((alternative) => alternative.length > 0);
  const hadPositive = alternatives.length > 0;
  const hits: ScoredHit[] = [];
  let allFull = 0;
  for (const item of prepared) {
    const { page } = item;
    if (parsed.tags.length > 0) {
      const pageTags = page.tags.map((tag) => normSearch(tag.trim()));
      if (!parsed.tags.every((wanted) => pageTags.includes(wanted))) continue;
    }
    if (parsed.paths.length > 0 && !parsed.paths.some((prefix) => item.path === prefix || item.path.startsWith(`${prefix}/`))) continue;
    if (parsed.excluded.length > 0 && parsed.excluded.some((term) => matchTerm(item, term, stats).matched)) continue;
    if (!hadPositive) {
      hits.push({
        id: page.id, path: page.path, title: page.title, updatedAt: page.updatedAt, score: 0, matchedIn: ['filter'], matchedTerms: 0, snippets: [], full: true,
      });
      allFull += 1;
      continue;
    }
    let bestFull: { score: number; matchedTerms: number; fields: Set<string>; spans: Array<{ start: number; end: number }> } | undefined;
    let bestPartial: { score: number; matchedTerms: number; fields: Set<string>; spans: Array<{ start: number; end: number }> } | undefined;
    for (const alternative of alternatives) {
      const fields = new Set<string>();
      const spans: Array<{ start: number; end: number }> = [];
      let score = 0;
      let matchedTerms = 0;
      for (const term of alternative) {
        const result = matchTerm(item, term, stats);
        if (!result.matched) continue;
        matchedTerms += 1;
        score += result.score;
        for (const field of result.fields) fields.add(field);
        for (const span of result.snippets) if (spans.length < 3) spans.push(span);
      }
      if (matchedTerms === 0) continue;
      const candidate = { score, matchedTerms, fields, spans };
      if (matchedTerms === alternative.length) {
        if (bestFull === undefined || candidate.score > bestFull.score) bestFull = candidate;
      } else if (bestFull === undefined && (bestPartial === undefined || candidate.matchedTerms > bestPartial.matchedTerms
        || (candidate.matchedTerms === bestPartial.matchedTerms && candidate.score > bestPartial.score))) {
        bestPartial = candidate;
      }
    }
    const chosen = bestFull ?? bestPartial;
    if (chosen === undefined) continue;
    const full = bestFull !== undefined;
    if (full) allFull += 1;
    hits.push({
      id: page.id,
      path: page.path,
      title: page.title,
      updatedAt: page.updatedAt,
      score: chosen.score,
      matchedIn: [...chosen.fields],
      matchedTerms: chosen.matchedTerms,
      snippets: buildSnippets(item, chosen.spans),
      full,
    });
  }
  return { hits, allFull, terms, hadPositive };
}

interface SnippetWindow {
  readonly start: number;
  readonly end: number;
}

function makeSnippet(content: string, start: number, end: number, radius = 90): string {
  const from = Math.max(0, start - radius);
  const to = Math.min(content.length, end + radius);
  const body = content.slice(from, to).replace(/\s+/gu, ' ').trim();
  return `${from > 0 ? '…' : ''}${body}${to < content.length ? '…' : ''}`;
}

function buildSnippets(item: PreparedPage, spans: readonly { readonly start: number; readonly end: number }[]): string[] {
  const windows: SnippetWindow[] = [];
  const snippets: string[] = [];
  for (const span of spans) {
    if (snippets.length >= 3) break;
    const at = span.start;
    const end = span.end;
    if (at < 0 || end > item.original.length) continue;
    if (windows.some((window) => at < window.end + 60 && end > window.start - 60)) continue;
    windows.push({ start: at, end });
    snippets.push(makeSnippet(item.original, at, end));
  }
  return snippets;
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const rows = a.length + 1;
  const cols = b.length + 1;
  let previous = Array.from({ length: cols }, (_, index) => index);
  for (let i = 1; i < rows; i += 1) {
    const current = new Array<number>(cols);
    current[0] = i;
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost);
    }
    previous = current;
  }
  return previous[cols - 1] ?? Math.max(a.length, b.length);
}

function suggestWords(pages: readonly FullPage[], labels: readonly string[]): string[] {
  const vocabulary = new Map<string, number>();
  for (const page of pages) {
    const text = normSearch(`${page.title} ${page.description} ${page.tags.join(' ')} ${page.content}`);
    for (const match of text.matchAll(/[\p{L}][\p{L}\p{N}_-]{2,}/gu)) {
      const word = match[0];
      vocabulary.set(word, (vocabulary.get(word) ?? 0) + 1);
    }
  }
  const suggestions: Array<{ word: string; distance: number; frequency: number }> = [];
  const seen = new Set<string>();
  for (const label of labels) {
    if (!/^[\p{L}]+$/u.test(label) || label.length < 4) continue;
    const limit = label.length <= 6 ? 1 : 2;
    for (const [word, frequency] of vocabulary) {
      if (word === label || Math.abs(word.length - label.length) > limit) continue;
      const distance = editDistance(label, word);
      if (distance === 0 || distance > limit) continue;
      if (!seen.has(word)) { seen.add(word); suggestions.push({ word, distance, frequency }); }
    }
  }
  return suggestions
    .sort((a, b) => a.distance - b.distance || b.frequency - a.frequency || a.word.localeCompare(b.word, 'ru'))
    .slice(0, 5)
    .map((item) => item.word);
}

/**
 * Поиск с ранжированием BM25 по тексту и весами полей (заголовок, путь, теги, описание).
 * Понимает кавычки для точной фразы, OR/| между вариантами, исключение `-слово`, фильтры tag: и path:.
 * Если по словам ничего не нашлось, пробует синонимы и подсказывает похожие слова из вики.
 */
export function searchFullPages(pages: readonly FullPage[], query: string, limit: number, offset = 0): SearchOutcome {
  const from = Math.max(0, Math.trunc(offset));
  const parsed = parseSearchQuery(query);
  const hasFilters = parsed.tags.length > 0 || parsed.paths.length > 0;
  if (parsed.alternatives.length === 0 && parsed.excluded.length === 0 && !hasFilters) {
    return { totalMatched: 0, returned: 0, offset: 0, terms: [], allTermsMatched: 0, results: [], suggestions: [], synonymsUsed: [] };
  }
  let run = runParsedQuery(pages, parsed, []);
  let synonymsUsed: string[] = [];
  let terms = parsed.terms;
  if (run.hits.length === 0 && run.hadPositive) {
    const extraAlternatives: QueryTerm[][] = [];
    const used: string[] = [];
    const extraTerms: string[] = [];
    for (const alternative of parsed.alternatives) {
      for (const term of alternative) {
        if (term.phrase !== null) continue;
        const replacements = synonymsFor(term.label);
        if (replacements === undefined) continue;
        for (const replacement of replacements) {
          const parsedReplacement = parseSearchQuery(replacement);
          const replacementTerms = parsedReplacement.alternatives.flat();
          if (replacementTerms.length === 0) continue;
          extraAlternatives.push(replacementTerms);
          used.push(`${term.label} → ${replacement}`);
          for (const replacementTerm of replacementTerms) if (!extraTerms.includes(replacementTerm.label)) extraTerms.push(replacementTerm.label);
        }
      }
    }
    if (extraAlternatives.length > 0) {
      run = runParsedQuery(pages, parsed, extraAlternatives);
      if (run.hits.length > 0) {
        synonymsUsed = used;
        terms = [...parsed.terms, ...extraTerms.filter((label) => !parsed.terms.includes(label))];
      }
    }
  }
  const pool = run.allFull > 0 ? run.hits.filter((hit) => hit.full) : [...run.hits];
  pool.sort((a, b) => b.score - a.score
    || b.matchedTerms - a.matchedTerms
    || (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0)
    || a.path.localeCompare(b.path, 'ru'));
  const results = pool.slice(from, from + Math.max(0, limit)).map(({ full, ...hit }) => {
    void full;
    return hit;
  });
  const suggestions = pool.length === 0 ? suggestWords(pages, parsed.terms) : [];
  return { totalMatched: pool.length, returned: results.length, offset: from, terms, allTermsMatched: run.allFull, results, suggestions, synonymsUsed };
}

interface TreeNode {
  readonly name: string;
  page?: PageMeta;
  readonly children: Map<string, TreeNode>;
}

/** Иерархическое дерево путей; у каждой страницы виден точный путь для wiki_read. */
export function formatTree(pages: readonly PageMeta[], root?: string): string {
  const prefix = normalizePath(root ?? '');
  const scope = pages.filter((p) => prefix === '' || p.path === prefix || p.path.startsWith(`${prefix}/`));
  if (scope.length === 0) return '';

  const roots = new Map<string, TreeNode>();
  for (const page of scope) {
    const segments = page.path === prefix
      ? [normalizePath(page.path).split('/').pop() ?? page.path]
      : normalizePath(page.path).split('/');
    let level = roots;
    let node: TreeNode | undefined;
    for (const segment of segments) {
      node = level.get(segment);
      if (node === undefined) {
        node = { name: segment, children: new Map() };
        level.set(segment, node);
      }
      level = node.children;
    }
    if (node !== undefined) node.page = page;
  }

  const lines: string[] = [];
  const render = (node: TreeNode, depth: number): void => {
    const indent = '  '.repeat(depth);
    if (node.page !== undefined) {
      lines.push(`${indent}${node.name} — ${node.page.title} · ${node.page.path}`);
    } else {
      lines.push(`${indent}${node.name}/`);
    }
    const children = [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    for (const child of children) render(child, depth + 1);
  };
  for (const node of [...roots.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'))) render(node, 0);
  return lines.join('\n');
}

export interface FormattedPage {
  readonly text: string;
  /** Текст страницы обрезан или взят не с начала. */
  readonly truncated: boolean;
  /** Длина всего текста страницы (без метаданных). */
  readonly totalChars: number;
  /** Длина выбранного тела: всей страницы или раздела. */
  readonly bodyLength: number;
  /** С какого символа тела начато окно. */
  readonly offset: number;
  /** Конец окна (не включая) в символах тела. */
  readonly end: number;
  readonly hasMore: boolean;
  /** Текст окна без метаданных и служебных пометок. */
  readonly body: string;
  /** Заголовок выбранного раздела или null, если читали всю страницу. */
  readonly section: string | null;
}

interface HeadingInfo {
  readonly level: number;
  readonly text: string;
  /** Номер строки с 0. */
  readonly line: number;
}

export interface PageSection {
  readonly heading: string;
  readonly level: number;
  /** Раздел целиком: от строки заголовка до следующего заголовка того же или более высокого уровня. */
  readonly text: string;
  readonly startLine: number;
  readonly endLine: number;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/u;
const HEADING = /^(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/u;

/** Заголовки markdown вне огороженных блоков кода. */
function scanHeadings(lines: readonly string[]): HeadingInfo[] {
  const out: HeadingInfo[] = [];
  let fence: string | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (fence !== undefined) {
      const closing = new RegExp(`^\\s{0,3}${fence[0]}{${fence.length},}\\s*$`, 'u');
      if (closing.test(line)) fence = undefined;
      continue;
    }
    const open = FENCE.exec(line);
    if (open !== null) {
      fence = open[1];
      continue;
    }
    const match = HEADING.exec(line);
    if (match !== null) out.push({ level: (match[1] ?? '#').length, text: (match[2] ?? '').trim(), line: index });
  }
  return out;
}

function normalizeHeading(input: string): string {
  return input.trim().replace(/^#+\s*/u, '').replace(/\s+/gu, ' ').toLowerCase();
}

export interface HeadingEntry {
  readonly level: number;
  readonly text: string;
  /** Номер строки с 1. */
  readonly line: number;
  /** Смещение в символах от начала текста страницы. */
  readonly offset: number;
}

/** Заголовки страницы по порядку: из них складывается оглавление и список разделов для чтения. */
export function listHeadings(content: string): HeadingEntry[] {
  const lines = content.split('\n');
  const offsets: number[] = [];
  let position = 0;
  for (const line of lines) {
    offsets.push(position);
    position += line.length + 1;
  }
  return scanHeadings(lines).map((heading) => ({
    level: heading.level,
    text: heading.text,
    line: heading.line + 1,
    offset: offsets[heading.line] ?? 0,
  }));
}

/**
 * Найти раздел по заголовку: сначала точное совпадение (без учёта регистра и лишних пробелов),
 * затем единственное вхождение подстроки. Подразделы входят в раздел, следующий заголовок
 * того же или более высокого уровня — уже нет. Заголовки внутри блоков кода не считаются.
 */
export function extractSection(content: string, headingQuery: string): PageSection | null {
  const wanted = normalizeHeading(headingQuery);
  if (wanted === '') return null;
  const lines = content.split('\n');
  const headings = scanHeadings(lines);
  const exact = headings.find((heading) => normalizeHeading(heading.text) === wanted);
  const partial = exact ?? (() => {
    const found = headings.filter((heading) => normalizeHeading(heading.text).includes(wanted));
    return found.length === 1 ? found[0] : undefined;
  })();
  if (partial === undefined) return null;
  const next = headings.find((heading) => heading.line > partial.line && heading.level <= partial.level);
  const endLine = next?.line ?? lines.length;
  const text = lines.slice(partial.line, endLine).join('\n').replace(/\s+$/u, '');
  return { heading: partial.text, level: partial.level, text, startLine: partial.line, endLine };
}

export interface PageTextOptions {
  /** С какого символа начинать окно (по умолчанию с 0). */
  readonly offset?: number;
  /** Читать не всю страницу, а раздел, заранее найденный через extractSection. */
  readonly section?: PageSection | null;
  /** Добавить в текстовый ответ оглавление страницы перед текстом. */
  readonly outline?: boolean;
}

export function formatPageText(page: FullPage, maxChars: number, options: PageTextOptions = {}): FormattedPage {
  const content = page.content;
  const section = options.section ?? null;
  const source = section !== null ? section.text : content;
  const bodyLength = source.length;
  const requested = Math.max(0, Math.trunc(options.offset ?? 0));
  const start = Math.min(requested, bodyLength);
  const end = Math.min(bodyLength, start + Math.max(0, maxChars));
  const body = source.slice(start, end);
  const hasMore = end < bodyLength;
  const truncated = start > 0 || hasMore;
  const lines: string[] = [
    `# ${page.title}`,
    `path: ${page.path}`,
    `locale: ${page.locale}`,
    `updated: ${page.updatedAt}`,
    `published: ${page.isPublished ? 'true' : 'false'}`,
  ];
  if (page.description !== '') lines.push(`description: ${page.description}`);
  if (page.tags.length > 0) lines.push(`tags: ${page.tags.join(', ')}`);
  if (section !== null) lines.push(`section: ${section.heading}`);
  if (options.outline === true) {
    const headings = listHeadings(content);
    lines.push('');
    if (headings.length === 0) lines.push('[оглавление: заголовков нет]');
    else {
      lines.push('Оглавление:');
      for (const heading of headings) {
        lines.push(`${'  '.repeat(Math.max(0, heading.level - 1))}- ${heading.text} (уровень ${heading.level}, строка ${heading.line}, offset ${heading.offset})`);
      }
    }
  }
  lines.push('', body);
  if (requested > bodyLength) {
    lines.push('', `[offset ${requested} за концом текста: всего ${bodyLength} символов${section !== null ? ' в разделе' : ''}]`);
  } else if (start === 0 && hasMore) {
    lines.push('', `[текст обрезан: показано ${body.length} из ${bodyLength} символов; увеличьте max_chars или дочитайте с offset=${end}]`);
  } else if (start > 0) {
    lines.push('', `[показано ${body.length} из ${bodyLength} символов, offset=${start}; ${hasMore ? `продолжение: offset=${end}` : 'дальше текста нет'}]`);
  }
  return {
    text: lines.join('\n'), truncated, totalChars: content.length, bodyLength, offset: start, end, hasMore, body, section: section?.heading ?? null,
  };
}

export interface RecentSelection {
  readonly total: number;
  readonly pages: readonly PageMeta[];
}

/** Опубликованные страницы, свежие сверху; since — граница включительно, миллисекунды epoch. */
export function selectRecentPages(pages: readonly PageMeta[], options: { limit?: number; since?: number; root?: string } = {}): RecentSelection {
  const prefix = normalizePath(options.root ?? '');
  const limit = Math.max(0, Math.trunc(options.limit ?? 10));
  const rows: Array<{ page: PageMeta; time: number }> = [];
  for (const page of pages) {
    if (!page.isPublished) continue;
    if (prefix !== '' && page.path !== prefix && !page.path.startsWith(`${prefix}/`)) continue;
    const parsed = Date.parse(page.updatedAt);
    const time = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
    if (options.since !== undefined && !(time >= options.since)) continue;
    rows.push({ page, time });
  }
  rows.sort((a, b) => {
    if (a.time === b.time) return a.page.path.localeCompare(b.page.path, 'ru');
    return b.time > a.time ? 1 : -1;
  });
  return { total: rows.length, pages: rows.slice(0, limit).map((row) => row.page) };
}

export interface TagCount {
  readonly tag: string;
  readonly count: number;
}

function inRoot(page: PageMeta, prefix: string): boolean {
  return page.isPublished && (prefix === '' || page.path === prefix || page.path.startsWith(`${prefix}/`));
}

/** Теги опубликованных страниц без учёта регистра: что встречается и на скольких страницах. */
export function collectTags(pages: readonly PageMeta[], root = ''): TagCount[] {
  const prefix = normalizePath(root);
  const counts = new Map<string, { tag: string; count: number }>();
  for (const page of pages) {
    if (!inRoot(page, prefix)) continue;
    const seen = new Set<string>();
    for (const raw of page.tags) {
      const tag = raw.trim();
      if (tag === '') continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const existing = counts.get(key);
      if (existing === undefined) counts.set(key, { tag, count: 1 });
      else existing.count += 1;
    }
  }
  return [...counts.values()].sort((a, b) => (b.count === a.count ? a.tag.localeCompare(b.tag, 'ru') : b.count - a.count));
}

/** Опубликованные страницы с заданным тегом (без учёта регистра), свежие сверху. */
export function pagesWithTag(pages: readonly PageMeta[], tagQuery: string, root = ''): PageMeta[] {
  const wanted = tagQuery.trim().toLowerCase();
  const prefix = normalizePath(root);
  if (wanted === '') return [];
  return pages
    .filter((page) => inRoot(page, prefix) && page.tags.some((tag) => tag.trim().toLowerCase() === wanted))
    .sort((a, b) => {
      const aTime = Date.parse(a.updatedAt);
      const bTime = Date.parse(b.updatedAt);
      const aValid = Number.isFinite(aTime);
      const bValid = Number.isFinite(bTime);
      if (aValid && bValid && aTime !== bTime) return bTime - aTime;
      if (aValid !== bValid) return aValid ? -1 : 1;
      return a.path.localeCompare(b.path, 'ru');
    });
}

export type LinkKind = 'internal' | 'external' | 'anchor';

export interface PageLink {
  /** Цель ссылки, как она записана в тексте (без угловых скобок). */
  readonly target: string;
  readonly kind: LinkKind;
  /** Точный путь опубликованной страницы, если цель указывает на неё. */
  readonly resolvedPath: string | null;
  readonly text: string;
}

/** Убрать блоки и фрагменты кода: ссылки внутри них — примеры, а не ссылки страницы. */
function stripCode(content: string): string {
  const lines = content.split('\n');
  const kept: string[] = [];
  let marker: string | undefined;
  for (const line of lines) {
    if (marker !== undefined) {
      if (new RegExp(`^\\s{0,3}${marker[0]}{${marker.length},}\\s*$`, 'u').test(line)) marker = undefined;
      kept.push('');
      continue;
    }
    const open = FENCE.exec(line);
    if (open !== null) {
      marker = open[1];
      kept.push('');
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n').replace(/(`+)[^`\n]*?\1/gu, ' ');
}

function classifyLink(rawTarget: string, known: ReadonlyMap<string, string>): { target: string; kind: LinkKind; resolvedPath: string | null } {
  const target = rawTarget.trim().replace(/^<|>$/gu, '');
  if (target === '') return { target, kind: 'internal', resolvedPath: null };
  if (target.startsWith('#')) return { target, kind: 'anchor', resolvedPath: null };
  if (/^[a-z][a-z0-9+.-]*:/iu.test(target)) return { target, kind: 'external', resolvedPath: null };
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    // Битая percent-последовательность: путь остаётся как записан.
  }
  const clean = decoded.split('#')[0]?.split('?')[0]?.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '').replace(/\/{2,}/gu, '/') ?? '';
  return { target, kind: 'internal', resolvedPath: known.get(clean.toLowerCase()) ?? null };
}

/**
 * Ссылки из markdown-текста страницы: `[текст](цель)`, `[текст][метка]` с определением `[метка]: цель`,
 * `<https://...>` и вики-ссылки `[[цель|текст]]`. Картинки `![...](...)` пропускаются; содержимое кода — тоже.
 * Повторы одной и той же цели (вид + цель) схлопываются; остаётся первое написание.
 * Внутренняя цель, совпадающая с опубликованным путём (без учёта регистра), получает resolvedPath.
 */
export function extractLinks(content: string, knownPaths: readonly string[] = []): PageLink[] {
  const known = new Map<string, string>();
  for (const pagePath of knownPaths) {
    const normalized = normalizePath(pagePath);
    if (normalized !== '') known.set(normalized.toLowerCase(), normalized);
  }
  const text = stripCode(content);
  const found: PageLink[] = [];
  const seen = new Set<string>();
  const add = (rawTarget: string, label: string): void => {
    const classified = classifyLink(rawTarget, known);
    if (classified.target === '') return;
    const key = `${classified.kind}\u0000${classified.target}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ ...classified, text: label.trim() });
  };

  const definitions = new Map<string, string>();
  for (const line of text.split('\n')) {
    const definition = /^\s{0,3}\[([^\]]+)\]:\s*<?(\S+?)>?(?:\s+["'(].*)?\s*$/u.exec(line);
    if (definition !== null) definitions.set((definition[1] ?? '').trim().toLowerCase(), definition[2] ?? '');
  }
  for (const match of text.matchAll(/\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/gu)) add(match[1] ?? '', match[2] ?? match[1] ?? '');
  for (const match of text.matchAll(/(!?)\[([^\]]*)\]\(\s*(<[^>]*>|[^()\s]+)(?:\s+["'][^"']*["'])?\s*\)/gu)) {
    if (match[1] === '!') continue;
    add(match[3] ?? '', match[2] ?? '');
  }
  for (const match of text.matchAll(/\[([^\]]+)\]\[([^\]]*)\]/gu)) {
    const label = (match[2] ?? '') === '' ? (match[1] ?? '') : (match[2] ?? '');
    const target = definitions.get(label.trim().toLowerCase());
    if (target !== undefined) add(target, match[1] ?? '');
  }
  for (const match of text.matchAll(/<((?:https?|ftp):\/\/[^>\s]+)>/giu)) add(match[1] ?? '', match[1] ?? '');
  return found;
}

export interface RelatedItem {
  readonly page: FullPage;
  readonly score: number;
  readonly reasons: readonly string[];
  readonly sharedTags: readonly string[];
  /** Страница-цель ссылается на кандидата. */
  readonly outgoing: boolean;
  /** Кандидат ссылается на страницу-цель. */
  readonly incoming: boolean;
  readonly sameSection: boolean;
}

function sectionOf(pagePath: string): string {
  const normalized = normalizePath(pagePath);
  const at = normalized.lastIndexOf('/');
  return at > 0 ? normalized.slice(0, at) : '';
}

/**
 * Связанные страницы: ссылки в обе стороны, общие теги и соседство по разделу.
 * Сортировка по баллам: ссылка +10, общий тег +3 (не больше трёх тегов), тот же раздел +2.
 */
export function relatedPages(target: FullPage, pages: readonly FullPage[], limit = 10): RelatedItem[] {
  const knownPaths = [...new Set([target.path, ...pages.map((page) => page.path)])];
  const targetLinks = new Set(extractLinks(target.content, knownPaths)
    .filter((link) => link.kind === 'internal' && link.resolvedPath !== null)
    .map((link) => link.resolvedPath as string));
  const targetTags = new Set(target.tags.map((tag) => tag.trim().toLowerCase()).filter((tag) => tag !== ''));
  const targetSection = sectionOf(target.path);
  const items: RelatedItem[] = [];
  for (const page of pages) {
    if (!page.isPublished || page.id === target.id) continue;
    if (normalizePath(page.path) === normalizePath(target.path)) continue;
    const outgoing = targetLinks.has(page.path);
    const incoming = extractLinks(page.content, knownPaths).some((link) => link.kind === 'internal' && link.resolvedPath === target.path);
    const sharedTags: string[] = [];
    const seenTags = new Set<string>();
    for (const tag of page.tags) {
      const key = tag.trim().toLowerCase();
      if (key === '' || seenTags.has(key)) continue;
      seenTags.add(key);
      if (targetTags.has(key)) sharedTags.push(tag.trim());
    }
    const sameSection = targetSection !== '' && sectionOf(page.path) === targetSection;
    const reasons: string[] = [];
    let score = 0;
    if (outgoing) { score += 10; reasons.push('текущая страница ссылается на эту'); }
    if (incoming) { score += 10; reasons.push('эта страница ссылается на текущую'); }
    if (sharedTags.length > 0) {
      score += Math.min(9, sharedTags.length * 3);
      reasons.push(`общие теги: ${sharedTags.join(', ')}`);
    }
    if (sameSection) { score += 2; reasons.push('тот же раздел'); }
    if (score === 0) continue;
    items.push({ page, score, reasons, sharedTags, outgoing, incoming, sameSection });
  }
  items.sort((a, b) => b.score - a.score
    || (a.page.updatedAt < b.page.updatedAt ? 1 : a.page.updatedAt > b.page.updatedAt ? -1 : 0)
    || a.page.path.localeCompare(b.page.path, 'ru'));
  return items.slice(0, Math.max(0, limit));
}

export interface BrokenLink {
  readonly from: PageMeta;
  readonly target: string;
  readonly text: string;
}

export interface DuplicateTitle {
  readonly title: string;
  readonly pages: readonly PageMeta[];
}

export interface AuditReport {
  readonly scanned: number;
  readonly knownPages: number;
  readonly brokenLinks: readonly BrokenLink[];
  readonly orphans: readonly PageMeta[];
  readonly untagged: readonly PageMeta[];
  readonly stale: readonly PageMeta[];
  readonly empty: readonly PageMeta[];
  readonly duplicateTitles: readonly DuplicateTitle[];
}

const DAY_MS = 86_400_000;

/**
 * Аудит опубликованных страниц: битые внутренние ссылки, сироты (на страницу никто не ссылается),
 * страницы без тегов, устаревшие, пустые и дублирующиеся заголовки. Только чтение, без сети.
 */
export function auditPages(pages: readonly FullPage[], options: { nowMs?: number; staleDays?: number; root?: string } = {}): AuditReport {
  const nowMs = options.nowMs ?? Date.now();
  const staleDays = Math.max(1, Math.trunc(options.staleDays ?? 90));
  const prefix = normalizePath(options.root ?? '');
  const all = pages.filter((page) => page.isPublished);
  const knownPaths = all.map((page) => page.path);
  const scope = prefix === '' ? all : all.filter((page) => page.path === prefix || page.path.startsWith(`${prefix}/`));
  const inScope = new Set(scope.map((page) => page.id));
  const incoming = new Map<string, Set<number>>();
  const brokenLinks: BrokenLink[] = [];
  for (const page of all) {
    for (const link of extractLinks(page.content, knownPaths)) {
      if (link.kind !== 'internal') continue;
      if (link.resolvedPath !== null) {
        if (link.resolvedPath === page.path) continue;
        let sources = incoming.get(link.resolvedPath);
        if (sources === undefined) { sources = new Set<number>(); incoming.set(link.resolvedPath, sources); }
        sources.add(page.id);
      } else if (inScope.has(page.id)) {
        brokenLinks.push({ from: page, target: link.target, text: link.text });
      }
    }
  }
  brokenLinks.sort((a, b) => a.from.path.localeCompare(b.from.path, 'ru') || a.target.localeCompare(b.target, 'ru'));
  const byPath = (a: PageMeta, b: PageMeta): number => a.path.localeCompare(b.path, 'ru');
  const orphans = scope.filter((page) => (incoming.get(page.path)?.size ?? 0) === 0).sort(byPath);
  const untagged = scope.filter((page) => page.tags.every((tag) => tag.trim() === '')).sort(byPath);
  const cutoff = nowMs - staleDays * DAY_MS;
  const timeOf = (page: PageMeta): number => {
    const parsed = Date.parse(page.updatedAt);
    return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
  };
  const stale = scope.filter((page) => timeOf(page) < cutoff)
    .sort((a, b) => (timeOf(a) === timeOf(b) ? byPath(a, b) : timeOf(a) < timeOf(b) ? -1 : 1));
  const empty = scope.filter((page) => page.content.trim() === '').sort(byPath);
  const grouped = new Map<string, { title: string; pages: PageMeta[] }>();
  for (const page of scope) {
    const title = page.title.trim();
    if (title === '') continue;
    const key = title.toLowerCase();
    const existing = grouped.get(key);
    if (existing === undefined) grouped.set(key, { title, pages: [page] });
    else existing.pages.push(page);
  }
  const duplicateTitles: DuplicateTitle[] = [...grouped.values()]
    .filter((group) => group.pages.length > 1)
    .map((group) => ({ title: group.title, pages: [...group.pages].sort(byPath) }))
    .sort((a, b) => a.title.localeCompare(b.title, 'ru'));
  return { scanned: scope.length, knownPages: all.length, brokenLinks, orphans, untagged, stale, empty, duplicateTitles };
}

export interface UnifiedDiff {
  /** Патч в формате unified diff (без заголовков файлов), обрезанный до maxLines строк. */
  readonly patch: string;
  readonly added: number;
  readonly removed: number;
  readonly unchanged: number;
  readonly truncated: boolean;
  readonly totalLines: number;
}

interface DiffOp {
  readonly op: 'equal' | 'add' | 'remove';
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
}

function computeDiffOps(before: string, after: string): DiffOp[] {
  const a = before === '' ? [] : before.replace(/\r\n/gu, '\n').split('\n');
  const b = after === '' ? [] : after.replace(/\r\n/gu, '\n').split('\n');
  const n = a.length;
  const m = b.length;
  if (n * m > 16_000_000) throw new Error('Слишком большой объём текста для построчного сравнения.');
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * width + j] = a[i] === b[j]
        ? (dp[(i + 1) * width + (j + 1)] ?? 0) + 1
        : Math.max(dp[(i + 1) * width + j] ?? 0, dp[i * width + (j + 1)] ?? 0);
    }
  }
  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ op: 'equal', text: a[i] ?? '', oldLine: i + 1, newLine: j + 1 });
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + (j + 1)] ?? 0)) {
      ops.push({ op: 'remove', text: a[i] ?? '', oldLine: i + 1, newLine: null });
      i += 1;
    } else {
      ops.push({ op: 'add', text: b[j] ?? '', oldLine: null, newLine: j + 1 });
      j += 1;
    }
  }
  while (i < n) { ops.push({ op: 'remove', text: a[i] ?? '', oldLine: i + 1, newLine: null }); i += 1; }
  while (j < m) { ops.push({ op: 'add', text: b[j] ?? '', oldLine: null, newLine: j + 1 }); j += 1; }
  return ops;
}

/**
 * Построчное сравнение двух текстов (LCS): патч в формате unified diff с контекстом вокруг изменений.
 * Счётчики added/removed/unchanged считаются по всему тексту, даже если вывод обрезан до maxLines.
 */
export function buildUnifiedDiff(before: string, after: string, options: { context?: number; maxLines?: number } = {}): UnifiedDiff {
  const context = Math.max(0, Math.trunc(options.context ?? 2));
  const maxLines = Math.max(1, Math.trunc(options.maxLines ?? 200));
  const ops = computeDiffOps(before, after);
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  const changes: number[] = [];
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index]?.op;
    if (op === 'add') added += 1;
    else if (op === 'remove') removed += 1;
    else unchanged += 1;
    if (op !== 'equal') changes.push(index);
  }
  if (changes.length === 0) return { patch: '', added, removed, unchanged, truncated: false, totalLines: 0 };
  const ranges: Array<{ start: number; end: number }> = [];
  for (const index of changes) {
    const start = Math.max(0, index - context);
    const end = Math.min(ops.length, index + context + 1);
    const last = ranges[ranges.length - 1];
    if (last !== undefined && start <= last.end) last.end = Math.max(last.end, end);
    else ranges.push({ start, end });
  }
  const output: string[] = [];
  for (const range of ranges) {
    const slice = ops.slice(range.start, range.end);
    const beforeOld = ops.slice(0, range.start).filter((item) => item.oldLine !== null).length;
    const beforeNew = ops.slice(0, range.start).filter((item) => item.newLine !== null).length;
    const oldCount = slice.filter((item) => item.op !== 'add').length;
    const newCount = slice.filter((item) => item.op !== 'remove').length;
    const oldStart = oldCount === 0 ? beforeOld : beforeOld + 1;
    const newStart = newCount === 0 ? beforeNew : beforeNew + 1;
    output.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const item of slice) output.push(`${item.op === 'equal' ? ' ' : item.op === 'add' ? '+' : '-'}${item.text}`);
  }
  const totalLines = output.length;
  const truncated = totalLines > maxLines;
  let patch = (truncated ? output.slice(0, maxLines) : output).join('\n');
  if (truncated) patch += `\n… показаны первые ${maxLines} ${pluralRu(maxLines, 'строка', 'строки', 'строк')} из ${totalLines}`;
  return { patch, added, removed, unchanged, truncated, totalLines };
}
