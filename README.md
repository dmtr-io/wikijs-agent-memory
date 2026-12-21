# wikijs-agent-memory

MCP-сервер для Wiki.js на Node.js 24 и TypeScript. По умолчанию только читает страницы, задачи, карточки знаний `knowledge-card/v1` и холодный код `source-shard/v1`. Запись и память задач включаются флагом `WIKIJS_WRITE=1`. Транспорты — stdio и Streamable HTTP `/mcp` с отдельным Bearer-токеном.

Русский · [English](README.en.md)

## Установка

Нужны Node.js 24+ и доступ к GraphQL Wiki.js. Зависимости ставятся по lock-файлу, затем TypeScript собирается в `dist/`.

```powershell
npm ci
npm run build
```

Адрес вики задаёт `WIKIJS_URL` (по умолчанию `http://localhost:3000/graphql`), токен — `WIKIJS_TOKEN` или файл `WIKIJS_TOKEN_FILE` (по умолчанию `~/.wikijs-agent-memory/token`). Файл токена перечитывается на каждый запрос.

```powershell
$env:WIKIJS_URL = 'https://wiki.example.com/graphql'
$env:WIKIJS_TOKEN_FILE = "$HOME\.wikijs-agent-memory\token"
npm start        # stdio
npm run http     # Streamable HTTP на 127.0.0.1:8790
```

## Инструменты

Без `WIKIJS_WRITE` регистрируется 18 инструментов только для чтения.

- Страницы: `wiki_tree`, `wiki_search`, `wiki_recent`, `wiki_tags`, `wiki_read`, `wiki_read_many`, `wiki_links`, `wiki_related`, `wiki_audit`, `wiki_history`, `wiki_diff`, `wiki_status`.
- Знания `knowledge-card/v1` в `Память/Рецепты/<domain>/<slug>`: `wiki_knowledge_search` (только метаданные, фильтры `domain`/`kind`/`status`), `wiki_knowledge_get` (карточка или раздел), `wiki_knowledge_related` (связи из разделов «Связанные» и «Альтернативы»; у найденных карточек есть `tags` и `updated_at`, у отсутствующих они `null`).
- Холодный код `source-shard/v1` в `Память/Код`: `wiki_code_outline` (метаданные архива), `wiki_code_search` (поиск по именам символов), `wiki_code_read` (точный диапазон строк или символ, проверка номеров строк и SHA-256, склейка на границе шардов).

С `WIKIJS_WRITE=1` добавляются ещё 11 инструментов: `wiki_create`, `wiki_update`, `wiki_append`, `wiki_move`, `wiki_delete`, `wiki_restore` и задачи `wiki_task_create`, `wiki_task_list`, `wiki_task_claim`, `wiki_task_update`, `wiki_task_complete`. Всего 29.

У каждого инструмента есть `outputSchema` и `structuredContent`; необязательный `locale` читает другую локаль. `wiki_read` возвращает `updatedAt`, он же нужен как `expected_updated_at` для `wiki_update`, `wiki_move`, `wiki_delete` и `wiki_restore`. Для `wiki_delete` дополнительно нужен `confirm: true`. Перед изменением сохраняются копии `.md` и `.json` в `WIKIJS_BACKUP_DIR`. `wiki_restore` восстанавливает текст версии через `pages.update`, сохраняя текущие метаданные и публикацию.

Формат манифестов `source-shard/v1` и примеры страниц публикуются в Wiki на странице `Память/Код/Индекс`. Пока боевых страниц кода нет, инструменты работают на синтетических фикстурах.

## HTTP-транспорт

```powershell
npm run http-token   # создать Bearer-токен для /mcp
npm run http         # 127.0.0.1:8790, только чтение
```

- `POST/GET/DELETE http://127.0.0.1:8790/mcp` — Streamable HTTP. Без заголовка `Authorization: Bearer <токен>` или с неверным токеном возвращается `401`.
- `GET http://127.0.0.1:8790/health` — открытый статус: версия, режим, число сессий. Токенов, путей и содержимого вики там нет.

`npm run http-token` создаёт `~/.wikijs-agent-memory/http-token` (путь меняется через `WIKIJS_HTTP_TOKEN_FILE`); `-- --force` пересоздаёт токен. Значение не печатается. Сессии живут в памяти процесса: до 100 одновременно, простаивающая закрывается через 30 минут; тело запроса ограничено 8 МБ.

Запись через HTTP включается переменной окружения самого сервера и действует для всех клиентов:

```powershell
$env:WIKIJS_WRITE = '1'
$env:WIKIJS_HTTP_HOST = '0.0.0.0'   # только в доверенной сети или за HTTPS-прокси
npm run http
```

Встроенного TLS нет: Bearer-токен и данные идут открыто. По умолчанию сервер слушает только loopback.

### Автозапуск в Windows

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-http-task.ps1 -StartNow
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\register-http-task.ps1 -Unregister
```

Скрипт собирает оконный лаунчер `dist/wikijs-agent-memory-http.exe` (при необходимости через `csc.exe`) и регистрирует задачу `wikijs-agent-memory-http` для текущего пользователя. Лаунчер запускает `dist/http-service.js`, пишет лог в `logs/http-service.log`, завершает `node.exe` вместе с задачей и перезапускает его при аварийном выходе с увеличивающейся паузой. Свои переменные окружения можно передать файлом `WIKIJS_NAME=value` через `-EnvFile`; допустимы только переменные с префиксом `WIKIJS_`, двойные кавычки в значениях не поддерживаются. Пример:

```dotenv
WIKIJS_URL=https://wiki.example.com/graphql
WIKIJS_TOKEN_FILE=C:\path\to\secrets\wikijs.token
WIKIJS_HTTP_TOKEN_FILE=C:\path\to\secrets\wikijs-agent-memory-http.token
```

## Подключение к DSH

В DeepSeek Harness сервер подключается как пользовательский MCP-коннектор с именем `wikijs`; инструменты появляются как `mcp__wikijs__wiki_*`.

- **Локальная команда (stdio):** в форме «Добавить MCP-сервер» укажите имя `wikijs`, способ «Локальная команда», команду — полный путь к `node.exe`, аргумент — полный путь к `dist\index.js`, переменные `WIKIJS_URL`, `WIKIJS_TOKEN_FILE` и при необходимости `WIKIJS_WRITE=1`. Автоматически: `npm run setup`, затем `node dist/cli.js install --write` (или `--no-write`).
- **URL (Streamable HTTP):** запустите сервер, укажите имя `wikijs`, способ «URL», адрес `http://127.0.0.1:8790/mcp` и Bearer-токен из `WIKIJS_HTTP_TOKEN_FILE`. Автоматически: `node dist/cli.js http-token`, затем `node dist/cli.js install --http http://127.0.0.1:8790/mcp`.

`npm run doctor` проверяет окружение, токен, вики и DSH. `node dist/cli.js uninstall` удаляет управляемый блок из `cordis.patch.yml`; чужие строки профиля не меняются. Не регистрируйте один и тот же сервер дважды: имя `wikijs` должно быть уникальным. Кнопка «Проверить» покажет 18 инструментов в режиме чтения или 29 с включённой записью.

## Переменные окружения

| Переменная | По умолчанию | Назначение |
|---|---|---|
| `WIKIJS_URL` | `http://localhost:3000/graphql` | Адрес GraphQL или базовый URL Wiki.js. |
| `WIKIJS_TOKEN` | — | Токен вики; секрет, важнее файла. |
| `WIKIJS_TOKEN_FILE` | `~/.wikijs-agent-memory/token` | Файл токена вики. |
| `WIKIJS_LOCALE` | `ru` | Локаль по умолчанию. |
| `WIKIJS_TIMEOUT_MS` | `15000` | Таймаут запроса к вики. |
| `WIKIJS_CACHE_TTL_MS` | `30000` | Время жизни кэша списка страниц и текстов для поиска. |
| `WIKIJS_LIST_LIMIT` | `500` | Сколько страниц Wiki.js используют списки и поиск MCP; полный список загружается и ограничивается на стороне MCP. |
| `WIKIJS_PREFETCH` | включён | Прогревать поисковый кэш после старта; `0` отключает. |
| `WIKIJS_INDEX_FILE` | файл в кэше ОС | Персистентный индекс; `off` отключает. |
| `WIKIJS_WRITE` | выключено | `1` включает запись и память задач. |
| `WIKIJS_WRITE_PREFIX` | `Память` | Разрешённые для записи пространства имён через запятую. |
| `WIKIJS_TASKS_PREFIX` | первый префикс + `/Задачи` | Пространство задач; должно входить в `WIKIJS_WRITE_PREFIX`. |
| `WIKIJS_BACKUP_DIR` | `<папка пакета>/backups` | Каталог резервных копий перед изменением. |
| `WIKIJS_DEBUG` | — | `1` выводит диагностическую строку без секретов. |
| `WIKIJS_HTTP_HOST` | `127.0.0.1` | Адрес прослушивания HTTP. |
| `WIKIJS_HTTP_PORT` | `8790` | Порт HTTP. |
| `WIKIJS_HTTP_TOKEN_FILE` | `~/.wikijs-agent-memory/http-token` | Файл Bearer-токена для `/mcp`. |

## Безопасность и проверка

Токены не печатаются и вырезаются из текста ошибок; HTTP Bearer-токен сравнивается за постоянное время по SHA-256. Файлы токенов лежат вне репозитория. Сервер работает с правами переданного токена: при административном токене границы записи держат разрешённые пространства, блокировки и резервные копии. `/health` открыт намеренно и не содержит секретов и путей. Содержимое страниц, задач, карточек знаний и шардов кода — недоверенные данные. Подробности: [SECURITY.md](SECURITY.md), [docs/threat-model.md](docs/threat-model.md).

```powershell
npm test           # сборка и тесты на тестовом двойнике Wiki.js
npm run test:live  # живой тест: WIKIJS_LIVE=1, WIKIJS_URL и токен
```

Тесты, CI и правила для контрибьюторов — в [CONTRIBUTING.md](CONTRIBUTING.md), карта исходников и инварианты — в [AGENTS.md](AGENTS.md), изменения — в [CHANGELOG.md](CHANGELOG.md). Лицензия: [MIT](LICENSE).
