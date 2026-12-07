import os
import secrets
from urllib.parse import urlencode
import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from pydantic import BaseModel

from database import get_db, log_audit, utcnow_iso
from webhooks import send_discord_webhook

router = APIRouter(prefix="/auth", tags=["auth"])

SESSION_COOKIE = "hanami_bp_session"
OAUTH_STATE_COOKIE = "hanami_oauth_state"
SESSION_MAX_AGE = 60 * 60 * 24 * 14  # 14 days

ROLE_DISPLAY = {
    "administrator": "Administrator",
    "curator": "Curator",
    "moderator": "Moderator",
}


def normalize_role(role: str | None) -> str:
    val = (role or "moderator").strip().lower()
    if val in ("owner", "administrator"):
        return "administrator"
    if val in ("admin", "curator"):
        return "curator"
    return "moderator"


def get_administrator_discord_id() -> str:
    return (
        os.getenv("ADMINISTRATOR_DISCORD_ID", "").strip()
        or os.getenv("OWNER_DISCORD_ID", "").strip()
    )


def get_serializer() -> URLSafeTimedSerializer:
    secret = os.getenv("SESSION_SECRET", "dev-insecure-secret-change-me")
    return URLSafeTimedSerializer(secret_key=secret, salt="hanami-bp-auth-v1")


def is_dev_mode() -> bool:
    return os.getenv("DEV_MODE", "true").lower() in ("1", "true", "yes")


def is_oauth_configured() -> bool:
    cid = os.getenv("DISCORD_CLIENT_ID", "").strip()
    csec = os.getenv("DISCORD_CLIENT_SECRET", "").strip()
    return bool(cid and csec and cid != "your_discord_client_id_here")


def build_discord_avatar(discord_id: str, avatar_hash: str | None) -> str:
    if avatar_hash:
        ext = "gif" if avatar_hash.startswith("a_") else "png"
        return f"https://cdn.discordapp.com/avatars/{discord_id}/{avatar_hash}.{ext}?size=128"
    try:
        idx = (int(discord_id) >> 22) % 6
    except ValueError:
        idx = 0
    return f"https://cdn.discordapp.com/embed/avatars/{idx}.png"


def set_session_cookie(response: Response, discord_id: str) -> None:
    token = get_serializer().dumps({"discord_id": discord_id})
    secure_cookie = os.getenv("DISCORD_REDIRECT_URI", "").startswith("https://")
    response.set_cookie(
        key=SESSION_COOKIE,
        value=token,
        max_age=SESSION_MAX_AGE,
        httponly=True,
        samesite="lax",
        secure=secure_cookie,
    )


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
                INSERT INTO users (discord_id, username, global_name, avatar_url, role, xp, claimed_tiers, created_at, last_login)
                VALUES (?, ?, ?, ?, ?, 0, '[]', ?, ?)
                """,
                (discord_id, username, global_name or username, avatar_url, role, now, now),
            )
            role_label = ROLE_DISPLAY.get(role, role)
            await log_audit(db, discord_id, "USER_JOINED", f"Первый вход пользователя {username} (роль: {role_label})")

        await db.commit()
        cur = await db.execute("SELECT * FROM users WHERE discord_id = ?", (discord_id,))
        row = await cur.fetchone()
        user_dict = dict(row)
        user_dict["role"] = normalize_role(user_dict.get("role"))
        return user_dict
    finally:
        await db.close()


async def get_current_user(request: Request) -> dict:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Требуется авторизация через Discord")
    try:
        data = get_serializer().loads(token, max_age=SESSION_MAX_AGE)
        discord_id = data.get("discord_id")
    except (BadSignature, SignatureExpired):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Сессия истекла, войдите заново")

    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM users WHERE discord_id = ?", (discord_id,))
        user = await cur.fetchone()
        if not user:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Пользователь не найден")
        user_dict = dict(user)
        user_dict["role"] = normalize_role(user_dict.get("role"))
        return user_dict
    finally:
        await db.close()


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


@router.get("/discord/login")
async def discord_login():
    if not is_oauth_configured():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Discord OAuth2 не настроен в переменных окружения (заполни DISCORD_CLIENT_ID и DISCORD_CLIENT_SECRET)",
        )
    state = secrets.token_urlsafe(24)
    params = {
        "client_id": os.getenv("DISCORD_CLIENT_ID", "").strip(),
        "redirect_uri": os.getenv("DISCORD_REDIRECT_URI", "http://localhost:8000/auth/discord/callback").strip(),
        "response_type": "code",
        "scope": "identify",
        "state": state,
        "prompt": "none",
    }
    url = f"https://discord.com/api/oauth2/authorize?{urlencode(params)}"
    resp = RedirectResponse(url=url, status_code=302)
    resp.set_cookie(key=OAUTH_STATE_COOKIE, value=state, max_age=300, httponly=True, samesite="lax")
    return resp


@router.get("/discord/callback")
async def discord_callback(request: Request, code: str | None = None, state: str | None = None, error: str | None = None):
    if error:
        return RedirectResponse(url=f"/?auth_error={error}", status_code=302)
    expected_state = request.cookies.get(OAUTH_STATE_COOKIE)
    if not code or not state or not expected_state or state != expected_state:
        return RedirectResponse(url="/?auth_error=invalid_state", status_code=302)

    client_id = os.getenv("DISCORD_CLIENT_ID", "").strip()
    client_secret = os.getenv("DISCORD_CLIENT_SECRET", "").strip()
    redirect_uri = os.getenv("DISCORD_REDIRECT_URI", "http://localhost:8000/auth/discord/callback").strip()

    async with httpx.AsyncClient(timeout=10.0) as client:
        token_resp = await client.post(
            "https://discord.com/api/oauth2/token",
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": redirect_uri,
            },
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        if token_resp.status_code != 200:
            return RedirectResponse(url="/?auth_error=token_exchange_failed", status_code=302)

        access_token = token_resp.json().get("access_token")
        me_resp = await client.get(
            "https://discord.com/api/users/@me",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if me_resp.status_code != 200:
            return RedirectResponse(url="/?auth_error=profile_fetch_failed", status_code=302)

        profile = me_resp.json()

    discord_id = str(profile["id"])
    username = profile.get("username", "unknown")
    global_name = profile.get("global_name") or username
    avatar_url = build_discord_avatar(discord_id, profile.get("avatar"))

    user = await upsert_discord_user(discord_id, username, global_name, avatar_url)
    role_label = ROLE_DISPLAY.get(user["role"], user["role"])
    await send_discord_webhook(
        "🔐 Вход в панель Баттл-пасса",
        f"**{user['global_name']}** (`{user['username']}`, ID: `{discord_id}`) авторизовался с ролью **{role_label}**.",
        color=0x00D2FF,
    )

    resp = RedirectResponse(url="/", status_code=302)
    resp.delete_cookie(OAUTH_STATE_COOKIE)
    set_session_cookie(resp, discord_id)
    return resp


class DevLoginRequest(BaseModel):
    role: str = "administrator"


@router.post("/dev-login")
async def dev_login(payload: DevLoginRequest, response: Response):
    if not is_dev_mode():
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="DEV_MODE отключён")

    norm = normalize_role(payload.role)
    presets = {
        "administrator": ("100000000000000001", "hanami_admin", "Hanami_Administrator", "administrator"),
        "curator": ("100000000000000002", "aoi_curator", "Aoi_Curator", "curator"),
        "moderator": ("100000000000000003", "ren_mod", "Ren_Moderator", "moderator"),
    }
    if norm not in presets:
        raise HTTPException(status_code=400, detail="Неизвестная роль")

    did, uname, gname, role = presets[norm]
    avatar_url = build_discord_avatar(did, None)
    user = await upsert_discord_user(did, uname, gname, avatar_url, forced_role=role)
    set_session_cookie(response, did)
    return {"ok": True, "user": user}


@router.post("/logout")
async def logout(response: Response):
    response.delete_cookie(SESSION_COOKIE)
    return {"ok": True}
