# HANAMI MODERATION — Staff Battle Pass (v7)

Веб-сервис системы Баттл-пасса для стаффа Discord-сервера **HANAMI Moderation** на базе **FastAPI + SQLite + Discord OAuth2**.

## Что нового в v7
- **Чистый старт уровней Баттл-пасса из БД:** при первом запуске сайта таблица `rewards` полностью пустая (уровни Баттл-пасса отсутствуют, предустановленных уровней нет). Все уровни создаются, редактируются, сортируются и хранятся исключительно в базе данных SQLite (`DATABASE_PATH`).
- **Фирменная иконка сервера (`static/server-icon.png` и `static/favicon.ico`):** добавлена во вкладку браузера (favicon), на экран авторизации и в шапку панели управления.
- **Зимний фон HANAMI Moderation (`static/bg-hanami.jpg`):** фирменный зимний арт сервера в стиле ледяной сакуры установлен на фон всего сайта.

## Иерархия ролей
- **👑 Administrator** (`administrator`) — полный доступ ко всему сервису, выдача/снятие прав Curator, начисление/списание Сакуры, просмотр Audit Log.
- **🛡️ Curator** (`curator`) — проверка отчётов модераторов, создание/редактирование заданий, создание и настройка уровней и призов Баттл-пасса в БД.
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
