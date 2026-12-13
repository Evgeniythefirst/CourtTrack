# CourtTrack

CourtTrack — веб-приложение для поиска и отслеживания арбитражных дел в Российской Федерации, а также работы с судебными документами.

## Возможности

- Поиск арбитражных дел по номеру дела или ИНН участника; в локальных demo-карточках — поиск по доступным полям, включая участников.
- Просмотр карточек дел и процессуальной информации.
- Сохранение дел в списке отслеживания для зарегистрированных пользователей.
- Регистрация и авторизация пользователей с хешированием паролей, серверными сессиями и CSRF-защитой.
- Просмотр и скачивание судебных документов в PDF.
- Библиотека пяти локальных обзоров судебной практики и постановлений Пленума Верховного Суда РФ.
- Полнотекстовый поиск по текстам доступных локальных судебных документов.

## Требования

- Node.js 22.x и npm. Версия Node.js 22 используется в GitHub Actions.
- PostgreSQL — для production-запуска и для локального запуска с серверным хранилищем PostgreSQL.
- Браузер для работы с интерфейсом.
- Доступ к интернету для установки зависимостей, smoke-тестов и работы с DataNewton, КАД или Яндекс.Диском.

## Установка

Склонируйте репозиторий и перейдите в его каталог:

```bash
git clone https://github.com/Evgeniythefirst/CourtTrack.git
cd CourtTrack
```

Установите зависимости из lock-файла:

```bash
npm ci
```

Создайте локальный файл окружения:

```bash
cp .env.example .env
```

Файл `.env` не добавляйте в Git и не передавайте третьим лицам.

## Переменные окружения

В `.env.example` перечислены следующие переменные:

- `COURTTRACK_STORAGE` — локальное хранилище (`local`, значение по умолчанию) или Яндекс.Диск (`yandex`).
- `COURTTRACK_DATA_PATH` — путь к JSON-файлу локального хранилища; по умолчанию `server/data/tracked-cases.json`.
- `YANDEX_DISK_OAUTH_TOKEN` — OAuth-токен с доступом `cloud_api:disk.app_folder`; требуется только при `COURTTRACK_STORAGE=yandex`.
- `DATANEWTON_API_KEY` — необязательный ключ DataNewton. Без него поиск работает в demo-режиме.
- `DATABASE_URL` — URL PostgreSQL. В production обязателен.
- `COURTTRACK_RATE_LIMIT_SECRET` — постоянный секрет rate limiting; в production должен содержать не менее 32 символов.
- `PORT` — порт API-сервера; по умолчанию `3001`.
- `HOST` — адрес API-сервера; локально по умолчанию `127.0.0.1`, в production по умолчанию `0.0.0.0`.

Для локального demo-запуска достаточно оставить значения `COURTTRACK_STORAGE=local`, `PORT=3001` и `HOST=127.0.0.1`. `DATANEWTON_API_KEY` можно не заполнять.

## Локальный запуск

Локальный режим использует JSON-файл и не требует PostgreSQL, если `DATABASE_URL` не задан. Откройте два терминала в корневом каталоге проекта.

В первом терминале запустите API:

```bash
npm run server
```

Во втором терминале запустите Vite:

```bash
npm run dev
```

Откройте адрес, указанный Vite в терминале, обычно `http://localhost:5173/`. Vite проксирует запросы `/api` на API-сервер `http://127.0.0.1:3001`.

Перед `npm run dev` автоматически выполняется `predev`, который строит поисковый индекс локальных PDF-документов.

## PostgreSQL и production

Production нельзя запускать на локальном JSON-хранилище. При `NODE_ENV=production` приложение требует непустой и корректный `DATABASE_URL` с PostgreSQL-схемой (`postgres://` или `postgresql://`). В production данные пользователей, сессий, отслеживаемых дел и сохранённых материалов хранятся в PostgreSQL.

Перед первым запуском сервера примените миграции к базе данных:

```bash
npm run migrate
```

Команда использует `DATABASE_URL` из `.env`. Миграции находятся в каталоге `migrations/`.

Для production после сборки запускается тот же Node.js-сервер, который раздаёт `dist` и обслуживает API на одном адресе:

```bash
npm run build
npm run server
```

Для Render используются следующие настройки:

```text
Build Command: npm ci && npm run build
Start Command: npm run server
```

В Render необходимо задать `NODE_ENV=production`, `DATABASE_URL` и постоянный `COURTTRACK_RATE_LIMIT_SECRET` длиной не менее 32 символов. Секрет можно сгенерировать локально:

```bash
openssl rand -base64 32
```

Порт и адрес в production обычно задаются платформой через `PORT`; сервер по умолчанию слушает `0.0.0.0`.

Локальное JSON-хранилище (`COURTTRACK_STORAGE=local`) предназначено для разработки и не заменяет PostgreSQL в production. Если в development задан `DATABASE_URL`, приложение также выбирает PostgreSQL вместо JSON-хранилища.

## Безопасность и известные ограничения

- Rate limiting использует `request.socket.remoteAddress`. За Render proxy это может быть IP-адрес прокси, поэтому несколько пользователей могут разделять один лимит.
- Произвольные `X-Forwarded-For` и другие forwarded headers не используются как доверенный источник IP.
- Rate-limit-счётчики хранятся в памяти процесса: они сбрасываются после перезапуска и не являются общими между несколькими экземплярами приложения.
- При горизонтальном масштабировании потребуется общее хранилище лимитов.
- CSP текущей конфигурации допускает `style-src 'unsafe-inline'`.

Это известные ограничения текущей конфигурации, а не утверждение о полной защищённости приложения.

## Тесты

Запустите серверные и API-тесты:

```bash
npm test
```

## Сборка

Для production-сборки интерфейса выполните:

```bash
npm run build
```

Перед сборкой автоматически выполняется `prebuild`, который проверяет PDF и генерирует индекс библиотеки.

## Playwright smoke-тесты

Smoke-тесты находятся в `tests/smoke/` и проверяют публичный сервис `https://courttrack.onrender.com/`, заданный в `playwright.config.js`. Для их запуска нужен доступ к этому адресу и установленный браузер Chromium.

Установите браузер:

```bash
npx playwright install chromium
```

В Linux CI GitHub Actions дополнительно устанавливает системные зависимости:

```bash
npx playwright install --with-deps chromium
```

После установки браузера запустите smoke-тесты:

```bash
npm run test:smoke
```

Smoke-тесты не запускают локальные `npm run server` и `npm run dev`; они обращаются к публичному Render-сервису.

## GitHub Actions

Workflow `.github/workflows/ci.yml` выполняет следующие шаги на Node.js 22:

1. `npm ci`.
2. `npm test`.
3. `npm run build`.
4. Ожидание доступности `https://courttrack.onrender.com/`.
5. `npx playwright install --with-deps chromium`.
6. `npm run test:smoke`.

## Структура проекта

- `src/` — интерфейс приложения.
- `server/` — серверная часть и API.
- `shared/` — общие модули.
- `public/` — PDF-документы и материалы библиотеки.
- `scripts/` — вспомогательные скрипты.
- `migrations/` — SQL-миграции PostgreSQL.
- `tests/smoke/` — Playwright smoke-тесты.
- `PRD.md` — требования к продукту.
- `DESIGN.md` — описание дизайн-системы.
- `ARCHITECTURE.md` — описание реализованной архитектуры.
