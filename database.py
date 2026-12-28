import os
from datetime import datetime, timezone
from pathlib import Path
import aiosqlite

DEFAULT_DB_PATH = "data/hanami_bp.db"


def get_db_path() -> str:
    return os.getenv("DATABASE_PATH", DEFAULT_DB_PATH).strip() or DEFAULT_DB_PATH


def utcnow_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


async def get_db() -> aiosqlite.Connection:
    db_path = get_db_path()
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    db = await aiosqlite.connect(db_path)
    db.row_factory = aiosqlite.Row
    await db.execute("PRAGMA foreign_keys = ON;")
    return db


async def log_audit(db: aiosqlite.Connection, actor_discord_id: str, action: str, details: str) -> None:
    await db.execute(
        """
        INSERT INTO audit_logs (actor_discord_id, action, details, created_at)
        VALUES (?, ?, ?, ?)
        """,
        (str(actor_discord_id), action, details, utcnow_iso()),
    )


async def _migrate_users_table_if_needed(db: aiosqlite.Connection) -> None:
    cur = await db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'")
    row = await cur.fetchone()
    if not row or not row["sql"]:
        return

    ddl = row["sql"]
    col_cur = await db.execute("PRAGMA table_info(users)")
    cols = [r["name"] for r in await col_cur.fetchall()]

    needs_rebuild = ("'master'" not in ddl) or ("custom_permissions" not in cols)
    if not needs_rebuild:
        return

    has_custom_perms = "custom_permissions" in cols
    await db.execute("PRAGMA foreign_keys = OFF;")
    try:
        await db.execute(
            """
            CREATE TABLE users_new (
                discord_id TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                global_name TEXT,
                avatar_url TEXT,
                role TEXT NOT NULL DEFAULT 'moderator' CHECK (role IN ('administrator', 'curator', 'master', 'moderator')),
                custom_permissions TEXT NOT NULL DEFAULT '{}',
                xp INTEGER NOT NULL DEFAULT 0,
                claimed_tiers TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                last_login TEXT NOT NULL
            )
            """
        )

        old_cur = await db.execute("SELECT * FROM users")
        old_rows = await old_cur.fetchall()
        for r in old_rows:
            raw_role = (r["role"] or "moderator").strip().lower()
            if raw_role in ("owner", "administrator"):
                norm_role = "administrator"
            elif raw_role in ("admin", "curator"):
                norm_role = "curator"
            elif raw_role == "master":
                norm_role = "master"
            else:
                norm_role = "moderator"

            cperms = r["custom_permissions"] if has_custom_perms and r["custom_permissions"] else "{}"
            await db.execute(
                """
                INSERT INTO users_new (
                    discord_id, username, global_name, avatar_url, role,
                    custom_permissions, xp, claimed_tiers, created_at, last_login
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    r["discord_id"],
                    r["username"],
                    r["global_name"],
                    r["avatar_url"],
                    norm_role,
                    cperms,
                    int(r["xp"] or 0),
                    r["claimed_tiers"] or "[]",
                    r["created_at"],
                    r["last_login"],
                ),
            )

        await db.execute("DROP TABLE users")
        await db.execute("ALTER TABLE users_new RENAME TO users")
        await db.commit()
    finally:
        await db.execute("PRAGMA foreign_keys = ON;")


async def _migrate_tasks_table_if_needed(db: aiosqlite.Connection) -> None:
    col_cur = await db.execute("PRAGMA table_info(tasks)")
    cols = {r["name"] for r in await col_cur.fetchall()}
    if not cols:
        return
    if "max_slots" not in cols:
        await db.execute("ALTER TABLE tasks ADD COLUMN max_slots INTEGER NOT NULL DEFAULT 0")
    if "is_daily" not in cols:
        await db.execute("ALTER TABLE tasks ADD COLUMN is_daily INTEGER NOT NULL DEFAULT 0")
    if "expires_at" not in cols:
        await db.execute("ALTER TABLE tasks ADD COLUMN expires_at TEXT")
    await db.commit()


async def init_db() -> None:
    db = await get_db()
    try:
        await db.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                discord_id TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                global_name TEXT,
                avatar_url TEXT,
                role TEXT NOT NULL DEFAULT 'moderator' CHECK (role IN ('administrator', 'curator', 'master', 'moderator')),
                custom_permissions TEXT NOT NULL DEFAULT '{}',
                xp INTEGER NOT NULL DEFAULT 0,
                claimed_tiers TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                last_login TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                description TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT 'chat',
                reward INTEGER NOT NULL CHECK (reward > 0),
                repeatable INTEGER NOT NULL DEFAULT 1,
                max_slots INTEGER NOT NULL DEFAULT 0,
                is_daily INTEGER NOT NULL DEFAULT 0,
                expires_at TEXT,
                is_active INTEGER NOT NULL DEFAULT 1,
                created_by TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS submissions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                task_id INTEGER NOT NULL,
                user_discord_id TEXT NOT NULL,
                proof TEXT NOT NULL,
                comment TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
                reviewer_discord_id TEXT,
                review_note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                reviewed_at TEXT,
                FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
                FOREIGN KEY (user_discord_id) REFERENCES users(discord_id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS rewards (
                tier INTEGER PRIMARY KEY,
                title TEXT NOT NULL,
                description TEXT NOT NULL,
                icon TEXT NOT NULL DEFAULT '/static/icons/prizes/prize_sakura_points.png',
                required_xp INTEGER NOT NULL CHECK (required_xp >= 0),
                is_premium INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                actor_discord_id TEXT NOT NULL,
                action TEXT NOT NULL,
                details TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            """
        )
        await db.commit()

        await _migrate_users_table_if_needed(db)
        await _migrate_tasks_table_if_needed(db)

        cur = await db.execute("SELECT COUNT(*) AS cnt FROM rewards")
        if (await cur.fetchone())["cnt"] == 0:
            default_rewards = [
                (1, "Монеты Ханами", "500 монет Ханами на баланс сервера", "/static/icons/prizes/prize_hanami_coin.png", 100, 0),
                (2, "Поинты модерации", "60 поинтов ветки модерации", "/static/icons/prizes/prize_sakura_points.png", 220, 0),
                (3, "Скидка на норму", "-20 поинтов к недельной норме", "/static/icons/prizes/prize_coupon.png", 360, 0),
                (4, "Снятие выговора", "Возможность снять 1 активный выговор", "/static/icons/prizes/prize_warn_clear.png", 520, 0),
                (5, "Войс «Курилка»", "Доступ в приватный войс вышки на 1 неделю", "/static/icons/prizes/prize_voice_vip.png", 700, 1),
                (6, "Монеты Ханами", "1000 монет Ханами", "/static/icons/prizes/prize_hanami_coin.png", 900, 0),
                (7, "Поинты модерации", "100 поинтов ветки модерации", "/static/icons/prizes/prize_sakura_points.png", 1100, 0),
                (8, "Украшение Discord", "Украшение профиля Discord на выбор до 7$", "/static/icons/prizes/prize_avatar_decor.png", 1350, 1),
                (9, "Telegram Premium", "Подписка Telegram Premium на ваш аккаунт", "/static/icons/prizes/prize_tg_premium.png", 1650, 1),
                (10, "Роль Elite", "Престижная донатная роль Elite на сервере", "/static/icons/prizes/prize_elite.png", 2000, 1),
                (11, "Discord Nitro", "Подписка Discord Nitro (10$)", "/static/icons/prizes/prize_nitro.png", 2400, 1),
                (12, "Роль Blessed", "Самая топовая донатная роль на сервере Hanami", "/static/icons/prizes/prize_blessed.png", 3000, 1),
            ]
            await db.executemany(
                """
                INSERT INTO rewards (tier, title, description, icon, required_xp, is_premium)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                default_rewards,
            )
            await db.commit()

        cur = await db.execute("SELECT COUNT(*) AS cnt FROM tasks")
        if (await cur.fetchone())["cnt"] == 0:
            now = utcnow_iso()
            default_tasks = [
                ("Закрыть 5 репортов", "Разбери 5 репортов пользователей с корректным вердиктом и приложи скриншоты.", "reports", 45, 1, 0, 1, None, 1, "system", now),
                ("Патруль голосовых каналов", "Проведи 30 минут дежурства в активных войсах сервера и зафиксируй порядок.", "voice", 35, 1, 0, 1, None, 1, "system", now),
                ("Оперативный вызов", "Первым отреагируй на срочный вызов модератора в чате или тикете.", "calls", 50, 1, 0, 0, None, 1, "system", now),
                ("Чистота основного чата", "Поддерживай порядок и помогай новичкам в основном чате в течение 1 часа.", "chat", 30, 1, 0, 1, None, 1, "system", now),
            ]
            await db.executemany(
                """
                INSERT INTO tasks (
                    title, description, category, reward, repeatable,
                    max_slots, is_daily, expires_at, is_active, created_by, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                default_tasks,
            )
            await db.commit()
    finally:
        await db.close()
