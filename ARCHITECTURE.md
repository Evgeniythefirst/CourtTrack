# Архитектура CourtTrack

Документ описывает поведение, подтверждённое текущим исходным кодом. Продуктовые намерения находятся в `PRD.md`, визуальные решения — в `DESIGN.md`; они не заменяют проверку реализации.

## 1. Общая схема

CourtTrack состоит из React-клиента, Node.js HTTP-сервера и одного из двух режимов хранения:

1. Vite собирает клиент из `src/`.
2. Клиент обращается к относительным `/api/...`. В development Vite проксирует их на `http://127.0.0.1:3001`; в production тот же Node.js-сервер раздаёт `dist` и API.
3. `server/app.js` маршрутизирует запросы, применяет security headers, origin/CSRF-проверки и rate limiting.
4. При `DATABASE_URL` используется PostgreSQL для аккаунтов, сессий и пользовательских списков. Без него в development выбирается JSON-файл или Яндекс.Диск; эти режимы не предоставляют auth storage.
5. DataNewton вызывается только при наличии `DATANEWTON_API_KEY`. Локальные PDF раздаются статически, PDF с КАД — через ограниченный серверный прокси.

Сервер использует `node:http`. По умолчанию `HOST` равен `127.0.0.1` в development и `0.0.0.0` в production. В development нужны `npm run server` и `npm run dev`; production после `npm run build` запускает `npm run server`.

## 2. Технологии и структура

- JavaScript ES modules, JSX, React 19 и React DOM; TypeScript в проекте не используется.
- Vite 7 и `@vitejs/plugin-react` — сборка и dev proxy.
- Node.js built-ins — HTTP, файловая система, криптография.
- `pg` — пул и запросы PostgreSQL; `dotenv` — загрузка `.env`.
- `pdfjs-dist` — построение индекса PDF и клиентский просмотр.
- `node:test` — тесты, запускаемые через `npm test`.

Ключевые каталоги: `src/` — UI; `server/` — API, auth, storage и интеграции; `shared/` — каталог материалов и поиск; `public/` — PDF и индекс; `migrations/` — SQL; `scripts/` — генерация индекса.

## 3. Аутентификация, сессии и CSRF

Полноценная регистрация и вход реализованы только когда сервер создан с PostgreSQL auth storage (это происходит при заданном корректном `DATABASE_URL`). В JSON/Yandex-режиме `/api/auth/*` возвращает `503 Authentication storage is not configured.`

- `POST /api/auth/register` нормализует email (trim/lowercase, максимум 254 символа), требует пароль длиной 10–1024 символа, хеширует его Node.js `scrypt` и вставляет пользователя в `users`. Повторный email даёт `409`.
- Хеш имеет формат `scrypt$N$r$p$salt$derivedKey`, параметры: N=16384, r=8, p=1, соль 16 байт, ключ 32 байта, maxmem 64 MiB. Вход через `POST /api/auth/login` проверяет хеш с `timingSafeEqual`; неверные данные дают одинаковый `401`.
- После регистрации или входа создаются 32-байтовые случайные session и CSRF secrets. В БД сохраняются только SHA-256-хеши обоих секретов. Сессия живёт 7 дней и проверяется при каждом защищённом запросе; истёкшая строка удаляется.
- Session cookie — `courttrack-session` в development и `__Host-courttrack-session` в production; она `HttpOnly`, `SameSite=Lax`, `Path=/`, а в production также `Secure`. CSRF cookie `courttrack-csrf` доступна JavaScript и используется клиентом в заголовке `X-CSRF-Token`.
- `/api/auth/me` возвращает публичный email текущей сессии. `POST /api/auth/logout` требует сессию, допустимый `Origin` и CSRF, удаляет сессию и очищает cookies.
- Изменяющие запросы `PUT /api/tracked-cases`, `PUT /api/student-materials` и logout требуют session cookie, совпадающий origin и корректный `X-CSRF-Token`. Для auth register/login origin также проверяется.
- Rate limiting хранится в памяти процесса, учитывает `request.socket.remoteAddress`; login дополнительно ограничивается HMAC-ключом email. Forwarded headers не доверяются.

## 4. Разграничение пользовательских данных

PostgreSQL store передаёт `authenticated.session.userId` в каждый read/write. `tracked_cases` и `saved_student_materials` имеют составные первичные ключи `(user_id, case_id/document_id)`, внешние ключи на `users(id)` и `ON DELETE CASCADE`. Поэтому списки дел и сохранённых материалов разделены по аккаунтам.

Сохраняются только ID: до 100 номеров дел формата `A\d{2}-\d+/\d{4}` и проверенные ID пяти материалов библиотеки. Полные карточки дел, события и документы в БД не сохраняются. При повторном открытии недоступная карточка заменяется placeholder; клиент пытается снова найти её через DataNewton.

## 5. PostgreSQL, миграции и хранилища

`server/storageConfig.js` выбирает PostgreSQL, если `DATABASE_URL` задан в любом окружении; в production он обязателен и должен быть `postgres://` или `postgresql://`. Пул: максимум 5 соединений, таймаут подключения 10 секунд; у server pool также `statement_timeout=15s` и `idle_in_transaction_session_timeout=30s`.

Миграции запускаются `npm run migrate`. `server/migrations.js` получает advisory lock, создаёт `schema_migrations`, применяет отсортированные файлы `migrations/NNN_*.sql` в транзакциях, записывает версии и освобождает lock.

Текущая схема:

- `users(id UUID, email UNIQUE, password_hash, created_at)`;
- `sessions(id, user_id, expires_at, created_at, csrf_token_hash)`;
- `tracked_cases(user_id, case_id, created_at)`;
- `saved_student_materials(user_id, document_id, created_at)`.

`001_initial.sql` использует `gen_random_uuid()` и предполагает доступность этой PostgreSQL-функции. `002_session_csrf.sql` добавляет хеш CSRF, удаляет старые строки sessions и делает поле обязательным.

В development без `DATABASE_URL`:

- `COURTTRACK_STORAGE=local` хранит оба общих списка в JSON `server/data/tracked-cases.json` (или `COURTTRACK_DATA_PATH`), с атомарной записью, ограничением 16 KiB и правами каталога 0700;
- `COURTTRACK_STORAGE=yandex` хранит тот же единый JSON-файл в `app:/tracked-cases.json` через OAuth Яндекс.Диска.

В этих fallback-режимах аутентификация не работает, поэтому списки не являются персональными. Production намеренно не разрешает fallback-хранилища.

## 6. Поиск и документы

Без DataNewton API сервер возвращает `source: "demo"`, а клиент фильтрует встроенный `demoCases`. С ключом `GET /api/cases/search?q=...` принимает только номер дела или ИНН из 10/12 цифр, отправляет до 20 результатов в DataNewton и нормализует доступные поля. Полный процессуальный журнал, заседания и полная история не генерируются автоматически.

Библиотека содержит пять статических материалов. `predev` и `prebuild` извлекают постраничный текст PDF в `public/student-documents/search-index.json`; браузер ищет по этому индексу. `PdfViewer` поддерживает просмотр, оглавление, поиск и скачивание; прокси КАД принимает только HTTPS-хост `kad.arbitr.ru`, поддерживает Range и имеет лимиты размера, времени, количества и параллельности запросов.

## 7. API

| Метод | Путь | Доступ и назначение |
|---|---|---|
| `POST` | `/api/auth/register` | PostgreSQL auth; создаёт аккаунт и сессию |
| `POST` | `/api/auth/login` | PostgreSQL auth; проверяет пароль и создаёт сессию |
| `GET` | `/api/auth/me` | текущая сессия |
| `POST` | `/api/auth/logout` | текущая сессия + CSRF |
| `GET/PUT` | `/api/tracked-cases` | auth; чтение/замена списка до 100 ID |
| `GET/PUT` | `/api/student-materials` | auth; чтение/замена закладок |
| `GET` | `/api/cases/search?q=...` | публичный поиск/demo marker |
| `GET` | `/api/documents/pdf?url=...` | публичный ограниченный прокси КАД |

PUT-тела ограничены 16 KiB и должны содержать ровно ожидаемое свойство. Неизвестные маршруты дают 404, неподдерживаемые методы — 405.

## 8. Ограничения и известные проблемы

- Auth storage отсутствует в local/Yandex fallback, поэтому локальный запуск без `DATABASE_URL` — однохранилищный demo-режим без регистрации и персонализации.
- Rate-limit counters in-memory: сбрасываются после перезапуска и не общие между экземплярами; за proxy несколько пользователей могут разделять IP-лимит.
- CSP допускает `style-src 'unsafe-inline'`; это не означает полной защищённости.
- Миграция не создаёт расширение/объект, предоставляющий `gen_random_uuid()`; PostgreSQL-окружение должно уже поддерживать функцию.
- Данные DataNewton зависят от внешнего сервиса и фактически возвращённых полей; demo-данные не являются официальной актуальной информацией.
