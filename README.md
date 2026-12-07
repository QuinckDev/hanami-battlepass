# MODERATION & CONTROL — HANAMI (Battle Pass для модераторов)

Полноценный веб-сервис системы Баттл-пасса для стаффа Discord-сервера на базе **FastAPI + SQLite + Discord OAuth2**.

## Возможности
- **Авторизация через Discord OAuth2** (`/auth/discord/login` и `/auth/discord/callback`).
- **Категории заданий**: Репорты, Вызовы, Войсы, Чат, Особые.
- **Лимит модераторов на задание (`max_slots`)**: можно задать, сколько человек могут выполнить задание; при отклонении заявки место автоматически освобождается.
- **Ежедневные и срочные задания**:
  - **☀️ Ежедневные задания**: автоматически обновляются каждый день в `00:00 МСК` с живым обратным отсчётом на карточке.
  - **⏳ Ограничение по времени**: можно задать таймер (2ч, 4ч, 8ч, 12ч, 24ч, до конца дня или точную дату/время по МСК).
- **Гибкая лента наград сезона (для Админов и Владельца)**: добавление (**+**), редактирование (**✏️**), удаление (**✕**) и перестановка мест (**◀ / ▶** или перетаскиванием).

## Деплой на Amvera Cloud (с бесплатным `*.amvera.io` доменом)
В корне проекта уже лежит готовый `amvera.yml`.
1. Загрузи содержимое папки `hanami-battlepass` в репозиторий проекта Amvera.
2. В разделе **«Переменные»** проекта задай:
   - `DATABASE_PATH` = `/data/hanami_bp.db`
   - `DISCORD_CLIENT_ID` = твой Client ID приложения Discord
   - `DISCORD_CLIENT_SECRET` = твой Client Secret приложения Discord
   - `DISCORD_REDIRECT_URI` = `https://<твой-домен>.amvera.io/auth/discord/callback`
   - `OWNER_DISCORD_ID` = твой числовой Discord ID
   - `SESSION_SECRET` = длинная случайная строка
   - `DEV_MODE` = `false`
   - `DISCORD_WEBHOOK_URL` = URL вебхука закрытого канала *(опционально)*
3. В **Discord Developer Portal → OAuth2 → Redirects** добавь `https://<твой-домен>.amvera.io/auth/discord/callback`.

## Локальный запуск
```bash
pip install -r requirements.txt
cp .env.example .env
uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```
