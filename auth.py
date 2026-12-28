import json
import os
import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from pydantic import BaseModel, Field

from database import get_db, log_audit, utcnow_iso
from webhooks import send_discord_webhook

router = APIRouter(prefix="/auth", tags=["auth"])

SESSION_MAX_AGE = 60 * 60 * 24 * 14  # 14 days

VALID_ROLES = ("administrator", "curator", "master", "moderator")

ROLE_DISPLAY = {
    "administrator": "Administrator",
    "curator": "Curator",
    "master": "Master",
    "moderator": "Moderator",
}

PERMISSIONS_META = [
    {
        "key": "review_submissions",
        "label": "Проверка заданий",
        "short": "Проверка",
        "description": "Одобрять и отклонять отчёты модераторов",
    },
    {
        "key": "manage_tasks",
        "label": "Управление заданиями",
        "short": "Задания",
        "description": "Создавать, редактировать, скрывать и удалять задания",
    },
    {
        "key": "manage_rewards",
        "label": "Уровни Баттл-пасса",
        "short": "Уровни",
        "description": "Добавлять, вставлять перед уровнями, менять и удалять призы",
    },
    {
        "key": "manage_users",
        "label": "Пользователи и права",
        "short": "Права/БД",
        "description": "Назначать роли, индивидуальные права, менять Сакуру и удалять из базы",
    },
    {
        "key": "view_audit",
        "label": "Журнал аудита",
        "short": "Аудит",
        "description": "Просматривать журнал действий персонала",
    },
]

VALID_PERMISSION_KEYS = {p["key"] for p in PERMISSIONS_META}

ROLE_DEFAULT_PERMISSIONS = {
    "administrator": {
        "review_submissions": True,
        "manage_tasks": True,
        "manage_rewards": True,
        "manage_users": True,
        "view_audit": True,
    },
    "curator": {
        "review_submissions": True,
        "manage_tasks": True,
        "manage_rewards": True,
        "manage_users": False,
        "view_audit": False,
    },
    "master": {
        "review_submissions": True,
        "manage_tasks": False,
        "manage_rewards": False,
        "manage_users": False,
        "view_audit": False,
    },
    "moderator": {
        "review_submissions": False,
        "manage_tasks": False,
        "manage_rewards": False,
        "manage_users": False,
        "view_audit": False,
    },
}


def normalize_role(role: str | None) -> str:
    val = (role or "moderator").strip().lower()
    if val in ("owner", "administrator"):
        return "administrator"
    if val in ("admin", "curator"):
        return "curator"
    if val == "master":
        return "master"
    return "moderator"


def parse_custom_permissions(raw: str | dict | None) -> dict[str, bool]:
    if isinstance(raw, dict):
        data = raw
    elif isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
            data = parsed if isinstance(parsed, dict) else {}
        except Exception:
            data = {}
    else:
        data = {}

    clean: dict[str, bool] = {}
    for k, v in data.items():
        if k in VALID_PERMISSION_KEYS and isinstance(v, bool):
            clean[k] = v
    return clean


def resolve_permissions(role: str | None, custom_raw: str | dict | None = None) -> dict[str, bool]:
    norm = normalize_role(role)
    base = dict(ROLE_DEFAULT_PERMISSIONS.get(norm, ROLE_DEFAULT_PERMISSIONS["moderator"]))
    if norm == "administrator":
        return {k: True for k in VALID_PERMISSION_KEYS}
    overrides = parse_custom_permissions(custom_raw)
    base.update(overrides)
    return base


def enrich_user_dict(row_dict: dict) -> dict:
    user = dict(row_dict)
    user["role"] = normalize_role(user.get("role"))
    custom_map = parse_custom_permissions(user.get("custom_permissions"))
    user["custom_permissions"] = custom_map
    user["permissions"] = resolve_permissions(user["role"], custom_map)
    return user


def get_administrator_discord_id() -> str:
    return (
        os.getenv("ADMINISTRATOR_DISCORD_ID", "").strip()
        or os.getenv("OWNER_DISCORD_ID", "").strip()
    )


def get_discord_client_id() -> str:
    return os.getenv("DISCORD_CLIENT_ID", "").strip()


def get_serializer() -> URLSafeTimedSerializer:
    secret = os.getenv("SESSION_SECRET", "dev-insecure-secret-change-me")
    return URLSafeTimedSerializer(secret_key=secret, salt="hanami-bp-activity-v1")


def is_dev_mode() -> bool:
    return os.getenv("DEV_MODE", "true").lower() in ("1", "true", "yes")


def is_oauth_configured() -> bool:
    cid = get_discord_client_id()
    csec = os.getenv("DISCORD_CLIENT_SECRET", "").strip()
    return bool(cid and csec and cid != "your_discord_client_id_here")


def create_session_token(discord_id: str) -> str:
    return get_serializer().dumps({"discord_id": discord_id})


def build_discord_avatar(discord_id: str, avatar_hash: str | None) -> str:
    if avatar_hash:
        ext = "gif" if avatar_hash.startswith("a_") else "png"
        return f"https://cdn.discordapp.com/avatars/{discord_id}/{avatar_hash}.{ext}?size=256"
    try:
        idx = (int(discord_id) >> 22) % 6
    except ValueError:
        idx = 0
    return f"https://cdn.discordapp.com/embed/avatars/{idx}.png"


async def upsert_discord_user(
    discord_id: str,
    username: str,
    global_name: str | None,
    avatar_url: str,
    forced_role: str | None = None,
) -> dict:
    admin_id = get_administrator_discord_id()
    now = utcnow_iso()
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM users WHERE discord_id = ?", (discord_id,))
        existing = await cur.fetchone()

        if existing:
            role = normalize_role(existing["role"])
            if admin_id and discord_id == admin_id:
                role = "administrator"
            elif forced_role:
                role = normalize_role(forced_role)

            await db.execute(
                """
                UPDATE users
                SET username = ?, global_name = ?, avatar_url = ?, role = ?, last_login = ?
                WHERE discord_id = ?
                """,
                (username, global_name or username, avatar_url, role, now, discord_id),
            )
        else:
            if forced_role:
                role = normalize_role(forced_role)
            elif admin_id and discord_id == admin_id:
                role = "administrator"
            else:
                cnt_cur = await db.execute("SELECT COUNT(*) AS cnt FROM users")
                cnt_row = await cnt_cur.fetchone()
                role = "administrator" if (not admin_id and cnt_row["cnt"] == 0) else "moderator"

            await db.execute(
                """
                INSERT INTO users (
                    discord_id, username, global_name, avatar_url, role,
                    custom_permissions, xp, claimed_tiers, created_at, last_login
                )
                VALUES (?, ?, ?, ?, ?, '{}', 0, '[]', ?, ?)
                """,
                (discord_id, username, global_name or username, avatar_url, role, now, now),
            )
            role_label = ROLE_DISPLAY.get(role, role)
            await log_audit(db, discord_id, "USER_JOINED", f"Первый вход пользователя {username} (роль: {role_label})")

        await db.commit()
        cur = await db.execute("SELECT * FROM users WHERE discord_id = ?", (discord_id,))
        row = await cur.fetchone()
        return enrich_user_dict(dict(row))
    finally:
        await db.close()


async def get_current_user(request: Request) -> dict:
    auth_header = request.headers.get("Authorization", "")
    token = ""
    if auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()

    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Требуется запуск внутри Discord Activity",
        )
    try:
        data = get_serializer().loads(token, max_age=SESSION_MAX_AGE)
        discord_id = data.get("discord_id")
    except (BadSignature, SignatureExpired):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Сессия истекла, перезапустите Activity",
        )

    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM users WHERE discord_id = ?", (discord_id,))
        user = await cur.fetchone()
        if not user:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Пользователь не найден")
        return enrich_user_dict(dict(user))
    finally:
        await db.close()


def require_permission(perm_key: str):
    meta = next((p for p in PERMISSIONS_META if p["key"] == perm_key), None)
    perm_label = meta["label"] if meta else perm_key

    async def _checker(user: dict = Depends(get_current_user)) -> dict:
        if not user.get("permissions", {}).get(perm_key, False):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Недостаточно прав (требуется право: {perm_label})",
            )
        return user

    return _checker


require_reviewer = require_permission("review_submissions")
require_task_manager = require_permission("manage_tasks")
require_reward_manager = require_permission("manage_rewards")
require_user_manager = require_permission("manage_users")


async def require_curator(user: dict = Depends(get_current_user)) -> dict:
    if user["role"] not in ("curator", "administrator"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Недостаточно прав (нужен Curator или Administrator)",
        )
    return user


async def require_administrator(user: dict = Depends(get_current_user)) -> dict:
    if user["role"] != "administrator":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Доступно только Administrator")
    return user


class ActivityTokenRequest(BaseModel):
    code: str = Field(..., min_length=4, max_length=256)


@router.post("/activity/token")
async def exchange_activity_token(payload: ActivityTokenRequest):
    if not is_oauth_configured():
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="DISCORD_CLIENT_ID или DISCORD_CLIENT_SECRET не настроены на сервере",
        )

    client_id = get_discord_client_id()
    client_secret = os.getenv("DISCORD_CLIENT_SECRET", "").strip()

    async with httpx.AsyncClient(timeout=10.0) as client:
        token_resp = await client.post(
            "https://discord.com/api/oauth2/token",
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "grant_type": "authorization_code",
                "code": payload.code,
            },
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        if token_resp.status_code != 200:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=f"Ошибка обмена кода Discord ({token_resp.status_code})",
            )

        access_token = token_resp.json().get("access_token")
        if not access_token:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Discord не вернул access_token")

        me_resp = await client.get(
            "https://discord.com/api/users/@me",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if me_resp.status_code != 200:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Не удалось получить профиль Discord")

        profile = me_resp.json()

    discord_id = str(profile["id"])
    username = profile.get("username", "unknown")
    global_name = profile.get("global_name") or username
    avatar_url = build_discord_avatar(discord_id, profile.get("avatar"))

    user = await upsert_discord_user(discord_id, username, global_name, avatar_url)
    session_token = create_session_token(discord_id)

    role_label = ROLE_DISPLAY.get(user["role"], user["role"])
    await send_discord_webhook(
        "Вход в Hanami Activity",
        f"**{user['global_name']}** (`{user['username']}`, ID: `{discord_id}`) открыл Баттл-пасс с ролью **{role_label}**.",
        color=0xFF5CA8 if user["role"] == "master" else 0xE6193C,
    )

    return {
        "access_token": access_token,
        "session_token": session_token,
        "user": user,
    }


class DevLoginRequest(BaseModel):
    role: str = "administrator"


@router.post("/dev-login")
async def dev_login(payload: DevLoginRequest):
    if not is_dev_mode():
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="DEV_MODE отключён")

    norm = normalize_role(payload.role)
    presets = {
        "administrator": ("100000000000000001", "hanami_admin", "Hanami_Administrator", "administrator"),
        "curator": ("100000000000000002", "aoi_curator", "Aoi_Curator", "curator"),
        "master": ("100000000000000004", "yui_master", "Yui_Master", "master"),
        "moderator": ("100000000000000003", "ren_mod", "Ren_Moderator", "moderator"),
    }
    if norm not in presets:
        raise HTTPException(status_code=400, detail="Неизвестная роль")

    did, uname, gname, role = presets[norm]
    avatar_url = build_discord_avatar(did, None)
    user = await upsert_discord_user(did, uname, gname, avatar_url, forced_role=role)
    session_token = create_session_token(did)
    return {"ok": True, "session_token": session_token, "user": user}
