# Платформа репетитора

Монорепозиторий проекта: Next.js в `apps/web`, NestJS API в `apps/api`.
`packages/contracts` подготовлен для будущих общих контрактов.

Интерфейс сайта разрабатывается с Tailwind CSS, компонентами shadcn/ui в `apps/web/components/ui` и иконками Lucide. Конфигурация shadcn/ui находится в `apps/web/components.json`.

## Локальный запуск сайта

Нужны Node.js 22.22.3+ (либо 24.15+ или 26+) и pnpm 11.25.0.

```bash
pnpm install
pnpm dev:web
pnpm dev:api
```

Сайт откроется на http://localhost:3000, API — на http://localhost:3001.
Проверка API и подключения к БД: http://localhost:3001/health.
Документация API доступна в [Swagger UI](http://localhost:3001/docs), спецификация OpenAPI — в [JSON](http://localhost:3001/docs-json) и [YAML](http://localhost:3001/docs-yaml).
Страница `/status` показывает результат этой проверки. Сервер Next.js обращается к `http://127.0.0.1:3001`; если API расположен на другом адресе, задайте `API_URL` в `apps/web/.env.local` (например, `API_URL=http://127.0.0.1:3001`).
Команды `dev:web` и `dev:api` запускаются в отдельных терминалах.

Формы `/login` и `/register` обращаются к API через сервер Next.js с использованием `API_URL`. Для входа задайте `JWT_ACCESS_SECRET` в корневом `.env`. После входа в `/account` доступны код привязки и выход. Если access-токен истёк, личный кабинет обновляет сессию при следующем запросе. Сессия истекает после 30 дней без входа или обновления токена.

Оба токена хранятся в cookies с `HttpOnly` и `SameSite=Lax`. В production используются HTTPS, `Secure` и префикс `__Host-`. Для входа, работы с сессией и выхода серверные действия Next.js требуют точного совпадения `Origin` со схемой и `Host` сайта. При развёртывании за прокси сохраняйте внешний заголовок `Host`, включая порт, если он указан в origin. Сессии, созданные до этого изменения, требуют повторного входа.

Регистрация создаёт заявку `pending` по действующему коду.

Раздел `/account/users` доступен администраторам. Правила управления учётными записями и команда назначения первого администратора описаны в [документации API](apps/api/README.md#управление-учётными-записями).

Ограничение запросов API сейчас действует по IP сервера Next.js: при таком соединении посетители разделяют лимит. Перед эксплуатацией нескольких пользователей необходимо настроить доверенный прокси и ограничение с учётом IP клиента.

Проверки сайта: `pnpm lint:web`, `pnpm build:web`.
Проверки API: `pnpm lint:api`, `pnpm build:api`, `pnpm test:api`, `pnpm test:e2e:api`.

`apps/web` и `apps/api` собираются и развёртываются отдельно.

Пользователи с отдельным разрешением `audit.read` могут открыть журнал в `/account/audit`. Выдача разрешения и новые операции описаны в [документации API](apps/api/README.md#журнал-аудита).

## Тестовые профили

Профили созданы в текущей локальной базе PostgreSQL. Используйте их на [странице входа](http://localhost:3000/login).

| Роль | Почта | Пароль |
| --- | --- | --- |
| Ученик (`student`) | `test.student@example.test` | `T9a-ITCk_8IAcxLXsMj8ZRKF` |
| Репетитор (`tutor`) | `test.tutor@example.test` | `T9a-n417fHE05yg4zD37WYUd` |
| Родитель (`parent`) | `test.parent@example.test` | `T9a-xnO3vZoQMhGTpl7hFzP0` |
| Техадминистратор (`tech_admin`) | `test.tech-admin@example.test` | `T9a-B4hmgdqt6R-LDM24ri6S` |

Родитель и репетитор привязаны к тестовому ученику. Профили добавлены вручную в эту базу.

## Локальная база данных

PostgreSQL 17 запускается отдельно от приложений через Docker Compose:

```bash
cp .env.example .env
# Укажите собственный POSTGRES_PASSWORD в .env перед запуском
docker compose up -d postgres
docker compose ps
```

База доступна с компьютера по `127.0.0.1:5432` (порт можно изменить в `.env`).
Имя БД, пользователь и пароль указаны в `.env`. Из другого контейнера Compose адрес сервиса — `postgres:5432`.
В этом же `.env` можно настроить `API_PORT` для локального запуска NestJS. По умолчанию это `3001`.
Данные сохраняются в именованном томе `postgres_data` между перезапусками контейнера.

Проверить подключение и остановить базу:

```bash
docker compose exec postgres pg_isready -U tutor -d tutor
docker compose down
```

`docker compose down -v` удаляет том и все локальные данные БД. Команда `pnpm dev:api` применяет ожидающие миграции PostgreSQL перед запуском API. Ручной запуск миграций описан в [документации API](apps/api/README.md#postgresql-и-модель-данных).
