# HANAMI MODERATION — Staff Battle Pass (v8)

Веб-сервис системы Баттл-пасса для стаффа Discord-сервера **HANAMI Moderation** на базе **FastAPI + SQLite + Discord OAuth2**.

## Что исправлено в v8
- **Сброс кэша статики (`?v=8` + `Cache-Control: no-store` в `main.py`):** браузер больше не подтягивает старые `styles.css` и `app.js` от предыдущей версии — фон сайта и компактная иконка `48×48` отображаются сразу после деплоя.
- **Фон сайта (`static/bg-hanami.jpg`):** зимний пейзаж **HANAMI Moderation** виден на фоне по всей странице, карточки выполнены с полупрозрачным стеклом (`backdrop-filter: blur`).
- **Чистый старт уровней Баттл-пасса из БД:** при первом запуске уровней в таблице `rewards` нет (`0`), все уровни создаются и хранятся в SQLite.

## Деплой на Amvera Cloud
1. Загрузи содержимое папки `hanami-battlepass` в репозиторий проекта Amvera.
2. Задай переменные окружения (`DATABASE_PATH=/data/hanami_bp.db`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI`, `OWNER_DISCORD_ID`, `SESSION_SECRET`, `DEV_MODE=false`).
