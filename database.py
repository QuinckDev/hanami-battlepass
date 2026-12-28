import os
from datetime import datetime, timedelta, timezone
import aiosqlite

DATABASE_PATH = os.getenv("DATABASE_PATH", "./data/hanami_bp.db")
MSK_TZ = timezone(timedelta(hours=3))


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def utcnow_iso() -> str:
    return utcnow().isoformat()


def msk_today_str(dt: datetime | None = None) -> str:
    current = dt or utcnow()
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    return current.astimezone(MSK_TZ).strftime("%Y-%m-%d")


def next_msk_midnight_iso(dt: datetime | None = None) -> str:
    current = dt or utcnow()
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    msk_now = current.astimezone(MSK_TZ)
    next_mid = msk_now.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
    return next_mid.astimezone(timezone.utc).isoformat()


def parse_iso_utc(iso_str: str | None) -> datetime | None:
    if not iso_str:
        return None
    val = iso_str.strip()
    if val.endswith("Z"):
        val = val[:-1] + "+00:00"
    dt = datetime.fromisoformat(val)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


async def get_db() -> aiosqlite.Connection:
    os.makedirs(os.path.dirname(os.path.abspath(DATABASE_PATH)), exist_ok=True)
    db = await aiosqlite.connect(DATABASE_PATH)
    db.row_factory = aiosqlite.Row
    await db.execute("PRAGMA foreign_keys = ON;")
    return db


async def init_db() -> None:
    db = await get_db()
    try:
        # Migrate legacy users table (owner/admin or missing 'master' role in CHECK constraint)
        schema_cur = await db.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users';"
        )
        schema_row = await schema_cur.fetchone()
        if schema_row and schema_row["sql"] and (
            "'owner'" in schema_row["sql"] or "'master'" not in schema_row["sql"]
        ):
            await db.execute("PRAGMA foreign_keys = OFF;")
            await db.executescript(
                """
                CREATE TABLE users_new (
                    discord_id TEXT PRIMARY KEY,
                    username TEXT NOT NULL,
                    global_name TEXT,
                    avatar_url TEXT,
                    role TEXT NOT NULL DEFAULT 'moderator' CHECK (role IN ('administrator', 'curator', 'master', 'moderator')),
                    xp INTEGER NOT NULL DEFAULT 0,
                    claimed_tiers TEXT NOT NULL DEFAULT '[]',
                    permissions TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    last_login TEXT NOT NULL
                );

                INSERT INTO users_new (
                    discord_id, username, global_name, avatar_url,
                    role, xp, claimed_tiers, created_at, last_login
                )
                SELECT
                    discord_id, username, global_name, avatar_url,
                    CASE role
                        WHEN 'owner' THEN 'administrator'
                        WHEN 'admin' THEN 'curator'
                        ELSE role
                    END,
                    xp, claimed_tiers, created_at, last_login
                FROM users;

                DROP TABLE users;
                ALTER TABLE users_new RENAME TO users;
                """
            )
            await db.execute("PRAGMA foreign_keys = ON;")

        await db.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                discord_id TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                global_name TEXT,
                avatar_url TEXT,
                role TEXT NOT NULL DEFAULT 'moderator' CHECK (role IN ('administrator', 'curator', 'master', 'moderator')),
                xp INTEGER NOT NULL DEFAULT 0,
                claimed_tiers TEXT NOT NULL DEFAULT '[]',
                permissions TEXT NOT NULL DEFAULT '{}',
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
                icon TEXT NOT NULL DEFAULT 'prize_hanami_coin',
                required_xp INTEGER NOT NULL DEFAULT 100 CHECK (required_xp >= 0),
                is_premium INTEGER NOT NULL DEFAULT 0,
                badge_text TEXT NOT NULL DEFAULT '',
                badge_color TEXT NOT NULL DEFAULT ''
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

        # Safe migration for users table (per-user custom permissions JSON)
        u_cols_cur = await db.execute("PRAGMA table_info(users);")
        u_cols = [r["name"] for r in await u_cols_cur.fetchall()]
        if "permissions" not in u_cols:
            await db.execute("ALTER TABLE users ADD COLUMN permissions TEXT NOT NULL DEFAULT '{}';")

        # Safe migration for rewards table (required_xp, badge_text, badge_color)
        r_cols_cur = await db.execute("PRAGMA table_info(rewards);")
        r_cols = [r["name"] for r in await r_cols_cur.fetchall()]
        if "required_xp" not in r_cols:
            await db.execute("ALTER TABLE rewards ADD COLUMN required_xp INTEGER NOT NULL DEFAULT 100;")
            await db.execute("UPDATE rewards SET required_xp = tier * 100;")
        if "badge_text" not in r_cols:
            await db.execute("ALTER TABLE rewards ADD COLUMN badge_text TEXT NOT NULL DEFAULT '';")
        if "badge_color" not in r_cols:
            await db.execute("ALTER TABLE rewards ADD COLUMN badge_color TEXT NOT NULL DEFAULT '';")

        # Safe migration for tasks table (max_slots, is_daily, expires_at)
        t_cols_cur = await db.execute("PRAGMA table_info(tasks);")
        t_cols = [r["name"] for r in await t_cols_cur.fetchall()]
        if "max_slots" not in t_cols:
            await db.execute("ALTER TABLE tasks ADD COLUMN max_slots INTEGER NOT NULL DEFAULT 0;")
        if "is_daily" not in t_cols:
            await db.execute("ALTER TABLE tasks ADD COLUMN is_daily INTEGER NOT NULL DEFAULT 0;")
        if "expires_at" not in t_cols:
            await db.execute("ALTER TABLE tasks ADD COLUMN expires_at TEXT;")

        # Migrate legacy 'tickets' category to 'reports'
        await db.execute("UPDATE tasks SET category = 'reports' WHERE category = 'tickets';")

        # Seed default tasks if table is empty
        cur = await db.execute("SELECT COUNT(*) AS cnt FROM tasks;")
        row = await cur.fetchone()
        if row["cnt"] == 0:
            now_dt = utcnow()
            now = now_dt.isoformat()
            urgent_deadline = (now_dt + timedelta(hours=6)).isoformat()
            default_tasks = [
                (
                    "Ежедневный патруль войсов (1 час)",
                    "Ежедневное задание: провести 60 минут в голосовых каналах с активным мониторингом. Обновляется в 00:00 МСК.",
                    "voice",
                    45,
                    1,
                    0,
                    1,
                    None,
                    1,
                    "system",
                    now,
                ),
                (
                    "Срочный разбор репортов (первые 3 модератора)",
                    "Ограниченное задание: разобрать 5 репортов от игроков. Успеть могут только первые 3 модератора!",
                    "reports",
                    85,
                    0,
                    3,
                    0,
                    urgent_deadline,
                    1,
                    "system",
                    now,
                ),
                (
                    "Отработать 5 вызовов модерации",
                    "Оперативно принять 5 вызовов в голосовых или текстовых каналах и урегулировать конфликт.",
                    "calls",
                    70,
                    1,
                    0,
                    0,
                    None,
                    1,
                    "system",
                    now,
                ),
                (
                    "Очистка чата от спама и нарушений",
                    "Выдать 10 обоснованных мутов/варнов с корректным указанием пункта правил и доказательствами.",
                    "chat",
                    50,
                    1,
                    0,
                    0,
                    None,
                    1,
                    "system",
                    now,
                ),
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

        # Seed default Battle Pass tiers if empty
        cur = await db.execute("SELECT COUNT(*) AS cnt FROM rewards;")
        row = await cur.fetchone()
        if row["cnt"] == 0:
            default_rewards = [
                (1, "Старт сезона", "500 монет Ханами", "prize_hanami_coin", 100, 0),
                (2, "Поинты ветки", "50 поинтов модерации", "prize_mod_points", 250, 0),
                (3, "Снятие выговора", "Возможность снять 1 выговор", "prize_warn_clear", 450, 0),
                (4, "Скидка на норму", "-25 поинтов к недельной норме", "prize_norm_discount", 700, 0),
                (5, "Доступ в комнату «Курилка»", "Доступ в войс вышки на 1 неделю", "prize_kurilka", 1000, 1),
            ]
            await db.executemany(
                """
                INSERT INTO rewards (tier, title, description, icon, required_xp, is_premium)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                default_rewards,
            )

        await db.commit()
    finally:
        await db.close()


async def log_audit(db: aiosqlite.Connection, actor_discord_id: str, action: str, details: str) -> None:
    await db.execute(
        "INSERT INTO audit_logs (actor_discord_id, action, details, created_at) VALUES (?, ?, ?, ?)",
        (actor_discord_id, action, details, utcnow_iso()),
    )
