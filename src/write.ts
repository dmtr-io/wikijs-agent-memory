/** Opt-in инструменты записи Wiki.js: создание, правка и дописывание только в разрешённых пространствах имён. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { isSafeWritePath, isWithinPrefixes, type ServerConfig } from './config.js';
import { normalizePath, pluralRu, type FullPage } from './text.js';
import type { WikiClient } from './wiki.js';

const MAX_CONTENT_CHARS = 400_000;
const MAX_TITLE_CHARS = 300;
const MAX_DESCRIPTION_CHARS = 2_000;
const MAX_TAGS = 50;
const MAX_TAG_CHARS = 100;

const WRITE_ANNOTATIONS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const UPDATE_ANNOTATIONS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;
const localeArg = z.string().trim().min(1).max(32).optional()
  .describe('Локаль вики, например "ru" или "en". По умолчанию — локаль сервера из WIKIJS_LOCALE.');

export interface PageBackup {
  readonly path: string;
  readonly name: string;
}

/** Сохранить прежнюю версию страницы в каталог резервных копий: markdown и JSON с метаданными. */
export function backupPage(page: FullPage, config: ServerConfig, reason: string): PageBackup {
  fs.mkdirSync(config.backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
  const slug = normalizePath(page.path).replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 48).replace(/^_+|_+$/gu, '') || 'page';
  const suffix = crypto.randomBytes(3).toString('hex');
  const base = `${stamp}_${page.locale}_${slug}_${suffix}`;
  const markdownPath = path.join(config.backupDir, `${base}.md`);
  const metaPath = path.join(config.backupDir, `${base}.json`);
  fs.writeFileSync(markdownPath, page.content, 'utf8');
  fs.writeFileSync(metaPath, JSON.stringify({
    id: page.id,
    path: page.path,
    locale: page.locale,
    title: page.title,
    description: page.description,
    tags: page.tags,
    isPublished: page.isPublished,
    updatedAt: page.updatedAt,
    reason,
    savedAt: new Date().toISOString(),
  }, null, 2), 'utf8');
  return { path: markdownPath, name: path.basename(markdownPath) };
}

function targetLocaleOf(locale: string | undefined, config: ServerConfig): string {
  return (locale ?? config.locale).trim() || config.locale;
}

/** Проверить путь для записи: нормализованный, без перехода вверх и только в разрешённых пространствах имён. */
export function ensureWritablePath(rawPath: string, config: ServerConfig): string {
  const pagePath = normalizePath(rawPath);
  if (!isSafeWritePath(pagePath)) {
    throw new Error(`Недопустимый путь страницы: «${rawPath}». Нужен нормализованный путь вики без «..» и обратных слэшей.`);
  }
  if (!isWithinPrefixes(pagePath, config.writePrefixes)) {
    throw new Error(`Путь «${pagePath}» вне разрешённых для записи пространств имён: ${config.writePrefixes.join(', ')}.`);
  }
  return pagePath;
}

export function normalizeTags(tags: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const tag = raw.trim();
    if (tag === '') continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
  }
  return result;
}

function validateTitle(title: string): string {
  const clean = title.trim();
  if (clean === '') throw new Error('Заголовок страницы не может быть пустым.');
  if (clean.length > MAX_TITLE_CHARS) throw new Error(`Заголовок длиннее ${MAX_TITLE_CHARS} символов.`);
  return clean;
}

function validateContent(content: string): string {
  if (content.length > MAX_CONTENT_CHARS) throw new Error(`Текст страницы длиннее ${MAX_CONTENT_CHARS} символов.`);
  return content;
}

function validateDescription(description: string): string {
  if (description.length > MAX_DESCRIPTION_CHARS) throw new Error(`Описание длиннее ${MAX_DESCRIPTION_CHARS} символов.`);
  return description;
}

function validateTags(tags: readonly string[]): string[] {
  const clean = normalizeTags(tags);
  if (clean.length > MAX_TAGS) throw new Error(`Слишком много тегов: ${clean.length} (максимум ${MAX_TAGS}).`);
  for (const tag of clean) if (tag.length > MAX_TAG_CHARS) throw new Error(`Тег длиннее ${MAX_TAG_CHARS} символов: «${tag.slice(0, 30)}…»`);
  return clean;
}

function ok(text: string) {
  return { content: [{ type: 'text' as const, text }] };
}

function okStructured<T extends Record<string, unknown>>(text: string, structuredContent: T) {
  return { content: [{ type: 'text' as const, text }], structuredContent };
}

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { isError: true as const, content: [{ type: 'text' as const, text: message }] };
}

const createOutputSchema = z.object({
  created: z.boolean(),
  id: z.number().int(),
  path: z.string(),
  locale: z.string(),
  title: z.string(),
  description: z.string(),
  tags: z.array(z.string()),
  isPublished: z.boolean(),
  updatedAt: z.string(),
  contentChars: z.number().int(),
});

const updateOutputSchema = z.object({
  updated: z.boolean(),
  id: z.number().int(),
  path: z.string(),
  locale: z.string(),
  title: z.string(),
  updatedAt: z.string(),
  contentChars: z.number().int(),
  changedFields: z.array(z.string()),
  backup: z.string().nullable(),
});

const appendOutputSchema = z.object({
  appended: z.boolean(),
  id: z.number().int(),
  path: z.string(),
  locale: z.string(),
  updatedAt: z.string(),
  previousUpdatedAt: z.string(),
  addedChars: z.number().int(),
  contentChars: z.number().int(),
  backup: z.string(),
});

const moveOutputSchema = z.object({
  moved: z.boolean(),
  id: z.number().int(),
  fromPath: z.string(),
  fromLocale: z.string(),
  path: z.string(),
  locale: z.string(),
  title: z.string(),
  updatedAt: z.string(),
  backup: z.string().nullable(),
});

const deleteOutputSchema = z.object({
  deleted: z.boolean(),
  id: z.number().int(),
  path: z.string(),
  locale: z.string(),
  title: z.string(),
  previousUpdatedAt: z.string(),
  backup: z.string(),
});

const restoreOutputSchema = z.object({
  restored: z.boolean(),
  id: z.number().int(),
  path: z.string(),
  locale: z.string(),
  title: z.string(),
  versionId: z.number().int(),
  previousUpdatedAt: z.string(),
  updatedAt: z.string(),
  contentChars: z.number().int(),
  backup: z.string().nullable(),
});

const conflictMessage = (pagePath: string, current: string, expected: string): string =>
  `Конфликт версий страницы «${pagePath}»: ожидался updated_at=${expected}, сейчас ${current || 'неизвестно'}. `
  + 'Перечитайте страницу (wiki_read) и повторите изменение с актуальным expected_updated_at.';

/**
 * Регистрирует инструменты записи. Вызывается только при WIKIJS_WRITE=1; без флага сервер остаётся только для чтения.
 */
export function registerWriteTools(server: McpServer, client: WikiClient, config: ServerConfig): void {
  server.registerTool('wiki_create', {
    title: 'Создать страницу Wiki.js',
    description: 'Создать новую страницу только в разрешённых для записи пространствах имён (WIKIJS_WRITE_PREFIX). '
      + 'По умолчанию создаётся черновик (publish=false); publish=true сразу публикует. Существующую страницу не перезаписывает. '
      + 'Токен и права — административные, поэтому путь проверяется на допустимость и границы пространства имён.',
    inputSchema: z.object({
      path: z.string().min(1).describe('Путь новой страницы, например "Память/Заметки/Идея".'),
      title: z.string().min(1).describe('Заголовок страницы.'),
      content: z.string().describe('Markdown-текст страницы.'),
      locale: localeArg,
      description: z.string().optional().describe('Краткое описание (до 2000 символов).'),
      tags: z.array(z.string()).optional().describe('Теги страницы.'),
      publish: z.boolean().optional().describe('Опубликовать сразу (по умолчанию false — черновик).'),
    }),
    outputSchema: createOutputSchema,
    annotations: WRITE_ANNOTATIONS,
  }, async ({ path: rawPath, title, content, locale, description, tags, publish }) => {
    try {
      const localeName = targetLocaleOf(locale, config);
      const pagePath = ensureWritablePath(rawPath, config);
      const cleanTitle = validateTitle(title);
      const cleanContent = validateContent(content);
      const cleanDescription = validateDescription(description ?? '');
      const cleanTags = validateTags(tags ?? []);
      const isPublished = publish === true;
      const existing = await client.readByPath(pagePath, localeName);
      if (existing !== null) {
        return fail(new Error(`Страница «${pagePath}» (локаль ${localeName}) уже существует; для изменения используйте wiki_update или wiki_append.`));
      }
      const id = await client.createPage({
        path: pagePath, locale: localeName, title: cleanTitle, content: cleanContent,
        description: cleanDescription, tags: cleanTags, isPublished,
      });
      const fresh = await client.readByPath(pagePath, localeName);
      const structured = {
        created: true,
        id: fresh?.id ?? id,
        path: pagePath,
        locale: localeName,
        title: cleanTitle,
        description: cleanDescription,
        tags: cleanTags,
        isPublished: fresh?.isPublished ?? isPublished,
        updatedAt: fresh?.updatedAt ?? '',
        contentChars: cleanContent.length,
      };
      const status = structured.isPublished ? 'опубликована' : 'черновик (не виден в поиске и ресурсах до публикации)';
      return okStructured(`Создана страница «${pagePath}» (id ${structured.id}, локаль ${localeName}, ${status}); `
        + `символов: ${cleanContent.length}, теги: ${cleanTags.length > 0 ? cleanTags.join(', ') : 'нет'}.`, structured);
    } catch (error) {
      return fail(error);
    }
  });

  server.registerTool('wiki_update', {
    title: 'Изменить страницу Wiki.js',
    description: 'Изменить существующую страницу в разрешённом пространстве имён: текст, заголовок, описание, теги или публикацию. '
      + 'Перед изменением сохраняет резервную копию прежней версии в каталог WIKIJS_BACKUP_DIR (markdown + JSON). '
      + 'Требует expected_updated_at из последнего чтения — при расхождении возвращает конфликт и ничего не меняет. '
      + 'Путь и локаль страницы не меняются.',
    inputSchema: z.object({
      path: z.string().min(1).describe('Точный путь существующей страницы.'),
      expected_updated_at: z.string().min(1).describe('updated_at страницы из wiki_read/wiki_tree на момент чтения; защита от молчаливой перезаписи.'),
      locale: localeArg,
      title: z.string().min(1).optional().describe('Новый заголовок.'),
      content: z.string().optional().describe('Новый полный markdown-текст страницы.'),
      description: z.string().optional().describe('Новое описание.'),
      tags: z.array(z.string()).optional().describe('Новый полный список тегов.'),
      publish: z.boolean().optional().describe('true — опубликовать, false — снять с публикации (черновик).'),
    }),
    outputSchema: updateOutputSchema,
    annotations: UPDATE_ANNOTATIONS,
  }, async ({ path: rawPath, expected_updated_at: expectedUpdatedAt, locale, title, content, description, tags, publish }) => {
    try {
      if (title === undefined && content === undefined && description === undefined && tags === undefined && publish === undefined) {
        return fail(new Error('Укажите, что изменить: title, content, description, tags или publish.'));
      }
      const localeName = targetLocaleOf(locale, config);
      const pagePath = ensureWritablePath(rawPath, config);
      const page = await client.readByPath(pagePath, localeName);
      if (page === null) return fail(new Error(`Страница «${pagePath}» (локаль ${localeName}) не найдена.`));
      if (page.updatedAt !== expectedUpdatedAt) return fail(new Error(conflictMessage(pagePath, page.updatedAt, expectedUpdatedAt)));

      const nextTitle = title !== undefined ? validateTitle(title) : page.title;
      const nextContent = content !== undefined ? validateContent(content) : page.content;
      const nextDescription = description !== undefined ? validateDescription(description) : page.description;
      const nextTags = tags !== undefined ? validateTags(tags) : [...page.tags];
      const nextPublished = publish !== undefined ? publish : page.isPublished;
      const changedFields: string[] = [];
      if (nextTitle !== page.title) changedFields.push('title');
      if (nextContent !== page.content) changedFields.push('content');
      if (nextDescription !== page.description) changedFields.push('description');
      if (nextTags.join('\u0000') !== page.tags.join('\u0000')) changedFields.push('tags');
      if (nextPublished !== page.isPublished) changedFields.push('publish');
      if (changedFields.length === 0) {
        return okStructured(`Страница «${pagePath}» не изменена: переданные значения совпадают с текущими.`, {
          updated: false, id: page.id, path: pagePath, locale: localeName, title: page.title, updatedAt: page.updatedAt,
          contentChars: page.content.length, changedFields: [], backup: null,
        });
      }
      const backup = backupPage(page, config, `update: ${changedFields.join(', ')}`);
      await client.updatePage({
        id: page.id, path: page.path, locale: localeName, title: nextTitle, content: nextContent,
        description: nextDescription, tags: nextTags, isPublished: nextPublished,
      });
      const fresh = await client.readByPath(pagePath, localeName);
      if (fresh === null) throw new Error(`Страница «${pagePath}» сохранена, но не перечитана; проверьте её через wiki_read.`);
      const structured = {
        updated: true, id: fresh.id, path: fresh.path, locale: localeName, title: fresh.title, updatedAt: fresh.updatedAt,
        contentChars: fresh.content.length, changedFields, backup: backup.name,
      };
      return okStructured(`Страница «${pagePath}» обновлена (id ${fresh.id}); изменено: ${changedFields.join(', ')}. `
        + `Новый updated_at: ${fresh.updatedAt}; прежняя версия сохранена: ${backup.name}.`, structured);
    } catch (error) {
      return fail(error);
    }
  });

  server.registerTool('wiki_append', {
    title: 'Дописать страницу Wiki.js',
    description: 'Дописать текст в конец существующей страницы в разрешённом пространстве имён, сохранив заголовок, описание, теги и публикацию. '
      + 'Прежняя версия сохраняется в WIKIJS_BACKUP_DIR. Если передан expected_updated_at и он устарел — возвращает конфликт без изменений. '
      + 'Удобно для журналов и заметок; для задач памяти есть wiki_task_*.',
    inputSchema: z.object({
      path: z.string().min(1).describe('Точный путь существующей страницы.'),
      text: z.string().min(1).describe('Текст, который дописать в конец (markdown).'),
      locale: localeArg,
      separator: z.string().max(20).optional().describe('Разделитель между старым и новым текстом (по умолчанию два перевода строки).'),
      expected_updated_at: z.string().min(1).optional().describe('Ожидаемый updated_at страницы; если задан и не совпал — конфликт.'),
    }),
    outputSchema: appendOutputSchema,
    annotations: UPDATE_ANNOTATIONS,
  }, async ({ path: rawPath, text, locale, separator, expected_updated_at: expectedUpdatedAt }) => {
    try {
      const localeName = targetLocaleOf(locale, config);
      const pagePath = ensureWritablePath(rawPath, config);
      const page = await client.readByPath(pagePath, localeName);
      if (page === null) return fail(new Error(`Страница «${pagePath}» (локаль ${localeName}) не найдена.`));
      if (expectedUpdatedAt !== undefined && page.updatedAt !== expectedUpdatedAt) {
        return fail(new Error(conflictMessage(pagePath, page.updatedAt, expectedUpdatedAt)));
      }
      const sep = separator ?? '\n\n';
      const addition = sep + text;
      const nextContent = validateContent(page.content + addition);
      const backup = backupPage(page, config, 'append');
      await client.updatePage({
        id: page.id, path: page.path, locale: localeName, title: page.title, content: nextContent,
        description: page.description, tags: [...page.tags], isPublished: page.isPublished,
      });
      const fresh = await client.readByPath(pagePath, localeName);
      if (fresh === null) throw new Error(`Страница «${pagePath}» дополнена, но не перечитана; проверьте её через wiki_read.`);
      const structured = {
        appended: true, id: fresh.id, path: fresh.path, locale: localeName, updatedAt: fresh.updatedAt,
        previousUpdatedAt: page.updatedAt, addedChars: addition.length, contentChars: fresh.content.length, backup: backup.name,
      };
      return okStructured(`В страницу «${pagePath}» дописано ${addition.length} ${pluralRu(addition.length, 'символ', 'символа', 'символов')}; `
        + `новый updated_at: ${fresh.updatedAt}; прежняя версия сохранена: ${backup.name}.`, structured);
    } catch (error) {
      return fail(error);
    }
  });

  server.registerTool('wiki_move', {
    title: 'Переместить или переименовать путь страницы Wiki.js',
    description: 'Переместить существующую страницу в другой путь или локаль (переименовать путь). '
      + 'Исходный и новый путь должны быть в разрешённых для записи пространствах имён. Требует expected_updated_at из последнего чтения; при расхождении возвращает конфликт. '
      + 'Перед перемещением сохраняет резервную копию страницы. Заголовок не меняется — для него есть wiki_update(title=…).',
    inputSchema: z.object({
      path: z.string().min(1).describe('Текущий точный путь существующей страницы.'),
      new_path: z.string().min(1).describe('Новый путь страницы (нормализованный, без «..» и обратных слэшей).'),
      expected_updated_at: z.string().min(1).describe('updated_at страницы из wiki_read/wiki_tree на момент чтения.'),
      locale: localeArg,
      new_locale: z.string().trim().min(1).max(32).optional().describe('Локаль назначения; по умолчанию та же, что у исходной страницы.'),
    }),
    outputSchema: moveOutputSchema,
    annotations: UPDATE_ANNOTATIONS,
  }, async ({ path: rawPath, new_path: rawNewPath, expected_updated_at: expectedUpdatedAt, locale, new_locale: newLocale }) => {
    try {
      const sourceLocale = targetLocaleOf(locale, config);
      const pagePath = ensureWritablePath(rawPath, config);
      const destinationPath = ensureWritablePath(rawNewPath, config);
      const destinationLocale = (newLocale ?? sourceLocale).trim() || sourceLocale;
      const page = await client.readByPath(pagePath, sourceLocale);
      if (page === null) return fail(new Error(`Страница «${pagePath}» (локаль ${sourceLocale}) не найдена.`));
      if (page.updatedAt !== expectedUpdatedAt) return fail(new Error(conflictMessage(pagePath, page.updatedAt, expectedUpdatedAt)));
      if (page.path === destinationPath && sourceLocale === destinationLocale) {
        return okStructured(`Страница «${pagePath}» уже находится по этому пути и в этой локали — перемещение не требуется.`, {
          moved: false, id: page.id, fromPath: page.path, fromLocale: sourceLocale, path: page.path, locale: sourceLocale,
          title: page.title, updatedAt: page.updatedAt, backup: null,
        });
      }
      const occupied = await client.readByPath(destinationPath, destinationLocale);
      if (occupied !== null && occupied.id !== page.id) {
        return fail(new Error(`Страница «${destinationPath}» (локаль ${destinationLocale}) уже существует; перемещение не выполнено.`));
      }
      const backup = backupPage(page, config, `move: ${pagePath} [${sourceLocale}] -> ${destinationPath} [${destinationLocale}]`);
      await client.movePage(page.id, destinationPath, destinationLocale, sourceLocale);
      const fresh = await client.readByPath(destinationPath, destinationLocale);
      if (fresh === null) throw new Error(`Страница перемещена в «${destinationPath}», но не перечитана по новому пути; проверьте её через wiki_read.`);
      const structured = {
        moved: true, id: fresh.id, fromPath: pagePath, fromLocale: sourceLocale, path: fresh.path, locale: destinationLocale,
        title: fresh.title, updatedAt: fresh.updatedAt, backup: backup.name,
      };
      return okStructured(`Страница перемещена: «${pagePath}» [${sourceLocale}] → «${fresh.path}» [${destinationLocale}] (id ${fresh.id}). `
        + `Прежняя версия сохранена: ${backup.name}.`, structured);
    } catch (error) {
      return fail(error);
    }
  });

  server.registerTool('wiki_delete', {
    title: 'Удалить страницу Wiki.js',
    description: 'Удалить существующую страницу в разрешённом пространстве имён. Необратимо на стороне вики: перед удалением сохраняет резервную копию прежней версии в WIKIJS_BACKUP_DIR (.md и .json). '
      + 'Требует expected_updated_at из последнего чтения и явное подтверждение confirm=true; при расхождении updated_at или без подтверждения ничего не удаляет.',
    inputSchema: z.object({
      path: z.string().min(1).describe('Точный путь существующей страницы.'),
      expected_updated_at: z.string().min(1).describe('updated_at страницы из wiki_read/wiki_tree на момент чтения.'),
      confirm: z.boolean().describe('Обязательное подтверждение удаления: передайте true, только если страницу действительно нужно удалить.'),
      locale: localeArg,
    }),
    outputSchema: deleteOutputSchema,
    annotations: UPDATE_ANNOTATIONS,
  }, async ({ path: rawPath, expected_updated_at: expectedUpdatedAt, confirm, locale }) => {
    try {
      if (confirm !== true) return fail(new Error('Удаление не выполнено: нужно явное подтверждение confirm=true.'));
      const localeName = targetLocaleOf(locale, config);
      const pagePath = ensureWritablePath(rawPath, config);
      const page = await client.readByPath(pagePath, localeName);
      if (page === null) return fail(new Error(`Страница «${pagePath}» (локаль ${localeName}) не найдена.`));
      if (page.updatedAt !== expectedUpdatedAt) return fail(new Error(conflictMessage(pagePath, page.updatedAt, expectedUpdatedAt)));
      const backup = backupPage(page, config, 'delete');
      await client.deletePage(page.id, localeName);
      const structured = {
        deleted: true, id: page.id, path: pagePath, locale: localeName, title: page.title,
        previousUpdatedAt: page.updatedAt, backup: backup.name,
      };
      return okStructured(`Страница «${pagePath}» (id ${page.id}, локаль ${localeName}) удалена. Прежняя версия сохранена в резервной копии: ${backup.name}. `
        + `Автоматического восстановления удалённой страницы нет — копия лежит в ${config.backupDir}.`, structured);
    } catch (error) {
      return fail(error);
    }
  });

  server.registerTool('wiki_restore', {
    title: 'Восстановить текст версии страницы Wiki.js',
    description: 'Восстановить markdown-текст существующей страницы из сохранённой версии Wiki.js (version_id из wiki_history/wiki_diff). '
      + 'Меняется только текст: текущие заголовок, описание, теги и публикация сохраняются; путь и локаль не меняются. '
      + 'Требует expected_updated_at из последнего чтения; перед изменением сохраняет резервную копию текущей версии. Пишет новую версию через update, не вызывая pages.restore.',
    inputSchema: z.object({
      path: z.string().min(1).describe('Точный путь существующей страницы.'),
      version_id: z.number().int().positive().describe('versionId сохранённой версии из wiki_history/wiki_diff.'),
      expected_updated_at: z.string().min(1).describe('updated_at текущей страницы из wiki_read на момент чтения.'),
      locale: localeArg,
    }),
    outputSchema: restoreOutputSchema,
    annotations: UPDATE_ANNOTATIONS,
  }, async ({ path: rawPath, version_id: versionId, expected_updated_at: expectedUpdatedAt, locale }) => {
    try {
      const localeName = targetLocaleOf(locale, config);
      const pagePath = ensureWritablePath(rawPath, config);
      const page = await client.readByPath(pagePath, localeName);
      if (page === null) return fail(new Error(`Страница «${pagePath}» (локаль ${localeName}) не найдена.`));
      if (page.updatedAt !== expectedUpdatedAt) return fail(new Error(conflictMessage(pagePath, page.updatedAt, expectedUpdatedAt)));
      const version = await client.version(page.id, versionId);
      if (version === null || version.pageId !== page.id) {
        return fail(new Error(`Версия ${versionId} страницы «${pagePath}» (id ${page.id}) не найдена.`));
      }
      const restoredContent = validateContent(version.content);
      if (restoredContent === page.content) {
        return okStructured(`Текст страницы «${pagePath}» уже совпадает с версией ${versionId} — изменений нет.`, {
          restored: false, id: page.id, path: pagePath, locale: localeName, title: page.title, versionId,
          previousUpdatedAt: page.updatedAt, updatedAt: page.updatedAt, contentChars: page.content.length, backup: null,
        });
      }
      const backup = backupPage(page, config, `restore: version ${versionId}`);
      await client.updatePage({
        id: page.id, path: page.path, locale: localeName, title: page.title, content: restoredContent,
        description: page.description, tags: [...page.tags], isPublished: page.isPublished,
      });
      const fresh = await client.readByPath(pagePath, localeName);
      if (fresh === null) throw new Error(`Текст страницы «${pagePath}» записан из версии ${versionId}, но страница не перечитана; проверьте её через wiki_read.`);
      const structured = {
        restored: true, id: fresh.id, path: pagePath, locale: localeName, title: fresh.title, versionId,
        previousUpdatedAt: page.updatedAt, updatedAt: fresh.updatedAt, contentChars: fresh.content.length, backup: backup.name,
      };
      return okStructured(`Текст страницы «${pagePath}» восстановлен из версии ${versionId} (${fresh.content.length} символов). `
        + `Заголовок, описание, теги и публикация не менялись. Новый updated_at: ${fresh.updatedAt}; прежний текст сохранён: ${backup.name}.`, structured);
    } catch (error) {
      return fail(error);
    }
  });
}
