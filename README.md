# MODERATION & CONTROL — HANAMI (Battle Pass для модераторов)

Полноценный веб-сервис системы Баттл-пасса для стаффа Discord-сервера на базе **FastAPI + SQLite + Discord OAuth2**.

## Иерархия ролей
- **👑 Administrator** (`administrator`) — полный доступ ко всему сервису, выдача/снятие прав Curator, начисление/списание Сакуры, просмотр Audit Log.
- **🛡️ Curator** (`curator`) — проверка отчётов модераторов, создание/редактирование заданий, настройка уровней и призов Баттл-пасса.
- **❄️ Moderator** (`moderator`) — выполнение заданий, отправка отчётов, получение наград Баттл-пасса.

## Деплой на Amvera Cloud
В корне проекта уже лежит готовый `amvera.yml`.
1. Загрузи содержимое папки `hanami-battlepass` в репозиторий проекта Amvera.
2. В разделе **«Переменные»** проекта задай:
   - `DATABASE_PATH` = `/data/hanami_bp.db`
   - `DISCORD_CLIENT_ID` = твой Client ID приложения Discord
   - `DISCORD_CLIENT_SECRET` = твой Client Secret приложения Discord
   - `DISCORD_REDIRECT_URI` = `https://hanami-battlepass-quinck.mia0.amvera.tech/auth/discord/callback`
   - `OWNER_DISCORD_ID` = твой числовой Discord ID (получит права Administrator)
   - `SESSION_SECRET` = длинная случайная строка
   - `DEV_MODE` = `false`
   - `DISCORD_WEBHOOK_URL` = URL вебхука закрытого канала *(опционально)*
3. В **Discord Developer Portal → OAuth2 → Redirects** добавь `https://hanami-battlepass-quinck.mia0.amvera.tech/auth/discord/callback`.
