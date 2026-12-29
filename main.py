import json
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

import httpx
from dotenv import load_dotenv

load_dotenv()

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from auth import (
    DELEGATABLE_PERMISSIONS,
    PERMISSION_LABELS,
    ROLE_DEFAULT_PERMISSIONS,
    ROLE_DISPLAY,
    build_discord_avatar,
    compute_effective_permissions,
    get_current_user,
    get_discord_client_id,
    is_dev_mode,
    is_oauth_configured,
    normalize_role,
    parse_custom_permissions,
    require_administrator,
    require_permission,
    router as auth_router,
)
from database import (
    MSK_TZ,
    get_db,
    init_db,
    log_audit,
    msk_today_str,
    next_msk_midnight_iso,
    parse_iso_utc,
    utcnow,
    utcnow_iso,
)
from webhooks import send_discord_webhook


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    yield


app = FastAPI(title="Hanami Moderation Battle Pass", version="3.8.0", lifespan=lifespan)
app.include_router(auth_router)

STATIC_DIR = Path(__file__).parent / "static"
ICONS_DIR = STATIC_DIR / "assets" / "icons"
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


LEGACY_EXCLUDED_ICON_FILES = {
    "sakura", "double-sakura", "battlepass", "level-up", "xp-star", "fire",
    "crown", "trophy", "gamepad", "target", "duel", "wings", "shield",
    "rank-diamond", "coin", "chest", "headphones", "mic", "voice", "boost",
    "heart", "vip", "timer", "bell", "emoji-smile", "emoji-laugh",
    "emoji-wink", "emoji-love", "emoji-cool", "emoji-shock", "emoji-angry",
    "emoji-skull",
}


def get_available_icons() -> list[str]:
    if not ICONS_DIR.exists():
        return []
    keys = [
        p.stem
        for p in ICONS_DIR.glob("*.png")
        if p.is_file() and p.stem not in LEGACY_EXCLUDED_ICON_FILES
    ]
    # Put prize_* icons first, then ui_*, then any custom user uploads alphabetically
    keys.sort(key=lambda k: (0 if k.startswith("prize_") else (1 if k.startswith("ui_") else 2), k))
    return keys


def compute_level_from_rewards(xp: int, rewards: list[dict]) -> int:
    unlocked = [int(r["tier"]) for r in rewards if xp >= int(r["required_xp"])]
    return max(unlocked) if unlocked else 0


def serialize_user(row: dict, rewards: list[dict]) -> dict:
    xp = int(row["xp"])
    level = compute_level_from_rewards(xp, rewards)
    claimed = json.loads(row["claimed_tiers"] or "[]")
    role = normalize_role(row.get("role"))
    raw_perms = row.get("permissions")
    return {
        "discord_id": row["discord_id"],
        "username": row["username"],
        "global_name": row["global_name"] or row["username"],
        "avatar_url": row["avatar_url"],
        "role": role,
        "permissions": compute_effective_permissions(role, raw_perms),
        "custom_permissions": parse_custom_permissions(raw_perms),
        "xp": xp,
        "level": level,
        "claimed_tiers": claimed,
        "created_at": row["created_at"],
        "last_login": row["last_login"],
    }


def resolve_expires_at(duration_preset: str, custom_expires_at: str | None) -> str | None:
    now_dt = utcnow()
    preset = (duration_preset or "none").strip()
    if preset == "none":
        return None
    if preset == "2h":
        return (now_dt + timedelta(hours=2)).isoformat()
    if preset == "4h":
        return (now_dt + timedelta(hours=4)).isoformat()
    if preset == "8h":
        return (now_dt + timedelta(hours=8)).isoformat()
    if preset == "12h":
        return (now_dt + timedelta(hours=12)).isoformat()
    if preset == "24h":
        return (now_dt + timedelta(hours=24)).isoformat()
    if preset == "end_of_day":
        return next_msk_midnight_iso(now_dt)
    if preset == "custom":
        if not custom_expires_at or not custom_expires_at.strip():
            raise HTTPException(status_code=400, detail="Укажите точную дату и время окончания задания")
        raw = custom_expires_at.strip()
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=MSK_TZ)
            dt_utc = dt.astimezone(timezone.utc)
        except ValueError:
            raise HTTPException(status_code=400, detail="Неверный формат даты окончания")
        if dt_utc <= now_dt:
            raise HTTPException(status_code=400, detail="Время окончания должно быть в будущем")
        return dt_utc.isoformat()
    raise HTTPException(status_code=400, detail="Неизвестный пресет времени")


async def enrich_task_for_user(db, task_row: dict, user_discord_id: str) -> dict:
    task = dict(task_row)
    task_id = int(task["id"])
    max_slots = int(task.get("max_slots") or 0)
    is_daily = int(task.get("is_daily") or 0) == 1
    repeatable = int(task.get("repeatable") or 0) == 1
    now_dt = utcnow()
    today_msk = msk_today_str(now_dt)

    exp_dt = parse_iso_utc(task.get("expires_at"))
    is_expired = bool(exp_dt and now_dt >= exp_dt)

    sub_cur = await db.execute(
        """
        SELECT user_discord_id, status, created_at
        FROM submissions
        WHERE task_id = ? AND status IN ('pending', 'approved')
        """,
        (task_id,),
    )
    rows = await sub_cur.fetchall()

    relevant_rows = []
    for r in rows:
        if is_daily:
            created_dt = parse_iso_utc(r["created_at"])
            if created_dt and msk_today_str(created_dt) == today_msk:
                relevant_rows.append(r)
        else:
            relevant_rows.append(r)

    occupied_users = {r["user_discord_id"] for r in relevant_rows}
    occupied_slots = len(occupied_users)
    slots_left = max(0, max_slots - occupied_slots) if max_slots > 0 else None

    user_has_pending = any(
        r["user_discord_id"] == user_discord_id and r["status"] == "pending" for r in relevant_rows
    )
    user_has_approved = any(
        r["user_discord_id"] == user_discord_id and r["status"] == "approved" for r in relevant_rows
    )

    can_submit = True
    block_reason = ""

    if int(task.get("is_active") or 0) == 0:
        can_submit = False
        block_reason = "Задание отключено"
    elif is_expired:
        can_submit = False
        block_reason = "Время вышло"
    elif user_has_pending:
        can_submit = False
        block_reason = "На проверке"
    elif is_daily and user_has_approved:
        can_submit = False
        block_reason = "Выполнено сегодня"
    elif not is_daily and not repeatable and user_has_approved:
        can_submit = False
        block_reason = "Уже выполнено"
    elif max_slots > 0 and occupied_slots >= max_slots and user_discord_id not in occupied_users:
        can_submit = False
        block_reason = f"Мест нет ({occupied_slots}/{max_slots})"

    task["max_slots"] = max_slots
    task["is_daily"] = 1 if is_daily else 0
    task["is_expired"] = is_expired
    task["daily_reset_at"] = next_msk_midnight_iso(now_dt) if is_daily else None
    task["occupied_slots"] = occupied_slots
    task["slots_left"] = slots_left
    task["can_submit"] = can_submit
    task["block_reason"] = block_reason
    return task


@app.get("/")
async def index():
    return FileResponse(
        STATIC_DIR / "index.html",
        headers={"Cache-Control": "no-store, max-age=0"},
    )


@app.get("/api/config")
async def get_public_config():
    return {
        "dev_mode": is_dev_mode(),
        "oauth_configured": is_oauth_configured(),
        "discord_client_id": get_discord_client_id(),
    }


@app.get("/api/avatar-proxy")
async def proxy_discord_avatar(url: str = Query(..., min_length=10, max_length=500)):
    """Проксирует аватарки с cdn.discordapp.com, чтобы их не блокировал CSP внутри Discord Activity."""
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.netloc != "cdn.discordapp.com":
        raise HTTPException(status_code=400, detail="Недопустимый источник аватара")

    try:
        async with httpx.AsyncClient(timeout=6.0, follow_redirects=True) as client:
            resp = await client.get(url)
            if resp.status_code != 200:
                raise HTTPException(status_code=404, detail="Аватар не найден")
            content_type = resp.headers.get("content-type", "image/png")
            return Response(
                content=resp.content,
                media_type=content_type,
                headers={"Cache-Control": "public, max-age=3600"},
            )
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=502, detail="Не удалось загрузить аватар")


@app.get("/api/state")
async def get_state(user: dict = Depends(get_current_user)):
    db = await get_db()
    try:
        perms = user.get("effective_permissions") or compute_effective_permissions(
            user.get("role"), user.get("permissions")
        )
        can_manage_tasks = bool(perms.get("manage_tasks"))
        can_review = bool(perms.get("review_submissions"))
        can_adjust_xp = bool(perms.get("adjust_xp"))
        is_admin = user["role"] == "administrator"

        if can_manage_tasks:
            t_cur = await db.execute("SELECT * FROM tasks ORDER BY is_active DESC, is_daily DESC, id DESC")
        else:
            t_cur = await db.execute("SELECT * FROM tasks WHERE is_active = 1 ORDER BY is_daily DESC, id DESC")
        raw_tasks = [dict(r) for r in await t_cur.fetchall()]
        tasks = [await enrich_task_for_user(db, t, user["discord_id"]) for t in raw_tasks]

        r_cur = await db.execute("SELECT * FROM rewards ORDER BY tier ASC")
        rewards = []
        for r in await r_cur.fetchall():
            item = dict(r)
            item["badge_text"] = (item.get("badge_text") or "").strip()
            item["badge_color"] = (item.get("badge_color") or "").strip()
            rewards.append(item)

        lb_cur = await db.execute(
            "SELECT discord_id, username, global_name, avatar_url, role, xp FROM users WHERE role = 'moderator' ORDER BY xp DESC, created_at ASC LIMIT 15"
        )
        leaderboard = []
        for r in await lb_cur.fetchall():
            item = dict(r)
            item["role"] = normalize_role(item.get("role"))
            item["level"] = compute_level_from_rewards(int(item["xp"]), rewards)
            leaderboard.append(item)

        my_sub_cur = await db.execute(
            """
            SELECT s.*, t.title AS task_title, t.reward AS task_reward, t.category AS task_category
            FROM submissions s
            JOIN tasks t ON s.task_id = t.id
            WHERE s.user_discord_id = ?
            ORDER BY s.id DESC
            """,
            (user["discord_id"],),
        )
        my_submissions = [dict(r) for r in await my_sub_cur.fetchall()]

        curator_data = None
        if can_review or can_manage_tasks or can_adjust_xp or is_admin:
            all_submissions = []
            if can_review:
                all_sub_cur = await db.execute(
                    """
                    SELECT s.*,
                           t.title AS task_title,
                           t.reward AS task_reward,
                           t.category AS task_category,
                           u.username AS user_username,
                           u.global_name AS user_global_name,
                           u.avatar_url AS user_avatar_url
                    FROM submissions s
                    JOIN tasks t ON s.task_id = t.id
                    JOIN users u ON s.user_discord_id = u.discord_id
                    ORDER BY CASE WHEN s.status = 'pending' THEN 0 ELSE 1 END, s.id DESC
                    LIMIT 100
                    """
                )
                all_submissions = [dict(r) for r in await all_sub_cur.fetchall()]

            all_users = []
            audit_logs = []
            if is_admin:
                users_cur = await db.execute(
                    """
                    SELECT * FROM users
                    ORDER BY CASE role
                        WHEN 'administrator' THEN 0
                        WHEN 'curator' THEN 1
                        WHEN 'master' THEN 2
                        ELSE 3
                    END, xp DESC
                    """
                )
                all_users = [serialize_user(dict(r), rewards) for r in await users_cur.fetchall()]

                logs_cur = await db.execute("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 40")
                audit_logs = [dict(r) for r in await logs_cur.fetchall()]

            curator_data = {
                "submissions": all_submissions,
                "users": all_users,
                "audit_logs": audit_logs,
            }

        return {
            "user": serialize_user(user, rewards),
            "tasks": tasks,
            "rewards": rewards,
            "leaderboard": leaderboard,
            "my_submissions": my_submissions,
            "available_icons": get_available_icons(),
            "role_defaults": ROLE_DEFAULT_PERMISSIONS,
            "admin": curator_data,
        }
    finally:
        await db.close()


class SubmitTaskRequest(BaseModel):
    proof: str = Field(..., min_length=3, max_length=500)
    comment: str = Field(default="", max_length=500)


@app.post("/api/tasks/{task_id}/submit")
async def submit_task(task_id: int, payload: SubmitTaskRequest, user: dict = Depends(get_current_user)):
    db = await get_db()
    try:
        t_cur = await db.execute("SELECT * FROM tasks WHERE id = ? AND is_active = 1", (task_id,))
        task = await t_cur.fetchone()
        if not task:
            raise HTTPException(status_code=404, detail="Задание не найдено или отключено")

        enriched = await enrich_task_for_user(db, dict(task), user["discord_id"])
        if not enriched["can_submit"]:
            reason = enriched["block_reason"] or "Нельзя сдать отчёт по этому заданию"
            raise HTTPException(status_code=400, detail=f"Недоступно: {reason}")

        now = utcnow_iso()
        await db.execute(
            """
            INSERT INTO submissions (task_id, user_discord_id, proof, comment, status, created_at)
            VALUES (?, ?, ?, ?, 'pending', ?)
            """,
            (task_id, user["discord_id"], payload.proof.strip(), payload.comment.strip(), now),
        )
        await log_audit(
            db,
            user["discord_id"],
            "TASK_SUBMITTED",
            f"Отправлен отчёт по заданию «{task['title']}» (+{task['reward']} Сакуры)",
        )
        await db.commit()

        await send_discord_webhook(
            "Новая заявка на проверку!",
            f"**Модератор:** <@{user['discord_id']}> (`{user['global_name']}`)\n"
            f"**Задание:** {task['title']} (**+{task['reward']} Сакуры**)\n"
            f"**Доказательство:** {payload.proof.strip()}",
            color=0xFFD166,
        )
        return {"ok": True}
    finally:
        await db.close()


@app.post("/api/rewards/{tier}/claim")
async def claim_reward(tier: int, user: dict = Depends(get_current_user)):
    db = await get_db()
    try:
        r_cur = await db.execute("SELECT * FROM rewards WHERE tier = ?", (tier,))
        reward = await r_cur.fetchone()
        if not reward:
            raise HTTPException(status_code=404, detail="Уровень награды не найден")

        required_xp = int(reward["required_xp"])
        if int(user["xp"]) < required_xp:
            raise HTTPException(status_code=400, detail=f"Недостаточно Сакуры (нужно {required_xp})")

        claimed = json.loads(user["claimed_tiers"] or "[]")
        if tier in claimed:
            raise HTTPException(status_code=400, detail="Награда этого уровня уже получена")

        claimed.append(tier)
        claimed.sort()
        await db.execute(
            "UPDATE users SET claimed_tiers = ? WHERE discord_id = ?",
            (json.dumps(claimed), user["discord_id"]),
        )
        await log_audit(
            db,
            user["discord_id"],
            "REWARD_CLAIMED",
            f"Получена награда {tier} уровня: «{reward['title']}»",
        )
        await db.commit()

        await send_discord_webhook(
            "Получена награда Баттл-пасса",
            f"<@{user['discord_id']}> забрал награду **{tier} уровня** — **{reward['title']}** ({reward['description']}).",
            color=0xE6193C,
        )
        return {"ok": True}
    finally:
        await db.close()


@app.post("/api/rewards/claim-all")
async def claim_all_rewards(user: dict = Depends(get_current_user)):
    db = await get_db()
    try:
        r_cur = await db.execute("SELECT * FROM rewards ORDER BY tier ASC")
        rewards = [dict(r) for r in await r_cur.fetchall()]
        claimed = set(json.loads(user["claimed_tiers"] or "[]"))
        user_xp = int(user["xp"])

        newly_claimed = []
        for r in rewards:
            tier = int(r["tier"])
            if tier not in claimed and user_xp >= int(r["required_xp"]):
                claimed.add(tier)
                newly_claimed.append(r)

        if not newly_claimed:
            raise HTTPException(status_code=400, detail="Нет доступных наград для получения")

        await db.execute(
            "UPDATE users SET claimed_tiers = ? WHERE discord_id = ?",
            (json.dumps(sorted(claimed)), user["discord_id"]),
        )
        titles = ", ".join(f"Ур.{r['tier']} «{r['title']}»" for r in newly_claimed)
        await log_audit(
            db,
            user["discord_id"],
            "REWARDS_CLAIMED_ALL",
            f"Получены награды ({len(newly_claimed)} шт.): {titles}",
        )
        await db.commit()

        await send_discord_webhook(
            "Забраны награды Баттл-пасса",
            f"<@{user['discord_id']}> забрал сразу **{len(newly_claimed)}** нагр.: {titles}.",
            color=0xE6193C,
        )
        return {"ok": True, "count": len(newly_claimed)}
    finally:
        await db.close()


# ==========================================
# CURATOR & ADMINISTRATOR ENDPOINTS
# ==========================================


class ReviewSubmissionRequest(BaseModel):
    action: str = Field(..., pattern="^(approve|reject)$")
    review_note: str = Field(default="", max_length=300)


@app.post("/api/admin/submissions/{sub_id}/review")
async def review_submission(sub_id: int, payload: ReviewSubmissionRequest, curator: dict = Depends(require_permission("review_submissions"))):
    db = await get_db()
    try:
        s_cur = await db.execute(
            """
            SELECT s.*, t.title AS task_title, t.reward AS task_reward
            FROM submissions s
            JOIN tasks t ON s.task_id = t.id
            WHERE s.id = ?
            """,
            (sub_id,),
        )
        sub = await s_cur.fetchone()
        if not sub:
            raise HTTPException(status_code=404, detail="Заявка не найдена")
        if sub["status"] != "pending":
            raise HTTPException(status_code=400, detail="Эта заявка уже проверена")

        now = utcnow_iso()
        new_status = "approved" if payload.action == "approve" else "rejected"
        await db.execute(
            """
            UPDATE submissions
            SET status = ?, reviewer_discord_id = ?, review_note = ?, reviewed_at = ?
            WHERE id = ?
            """,
            (new_status, curator["discord_id"], payload.review_note.strip(), now, sub_id),
        )

        if new_status == "approved":
            await db.execute(
                "UPDATE users SET xp = xp + ? WHERE discord_id = ?",
                (int(sub["task_reward"]), sub["user_discord_id"]),
            )
            await log_audit(
                db,
                curator["discord_id"],
                "SUBMISSION_APPROVED",
                f"Одобрена заявка #{sub_id} для {sub['user_discord_id']} (+{sub['task_reward']} Сакуры за «{sub['task_title']}»)",
            )
            await send_discord_webhook(
                "Заявка одобрена!",
                f"<@{sub['user_discord_id']}> получил **+{sub['task_reward']} Сакуры** за задание «{sub['task_title']}».\n"
                f"**Проверил:** <@{curator['discord_id']}>",
                color=0x38E59A,
            )
        else:
            await log_audit(
                db,
                curator["discord_id"],
                "SUBMISSION_REJECTED",
                f"Отклонена заявка #{sub_id} для {sub['user_discord_id']} («{sub['task_title']}»)",
            )
            await send_discord_webhook(
                "Заявка отклонена",
                f"Заявка <@{sub['user_discord_id']}> по заданию «{sub['task_title']}» отклонена.\n"
                f"**Причина:** {payload.review_note.strip() or 'Не указана'}\n"
                f"**Проверил:** <@{curator['discord_id']}>",
                color=0xE6193C,
            )

        await db.commit()
        return {"ok": True}
    finally:
        await db.close()


class TaskPayload(BaseModel):
    title: str = Field(..., min_length=3, max_length=120)
    description: str = Field(..., min_length=5, max_length=500)
    category: str = Field(default="chat", pattern="^(chat|voice|reports|calls|special)$")
    reward: int = Field(..., ge=5, le=2000)
    task_mode: str = Field(default="repeatable", pattern="^(repeatable|once|daily)$")
    max_slots: int = Field(default=0, ge=0, le=500)
    duration_preset: str = Field(default="none", pattern="^(none|keep|2h|4h|8h|12h|24h|end_of_day|custom)$")
    custom_expires_at: str | None = None


@app.post("/api/admin/tasks")
async def create_task(payload: TaskPayload, curator: dict = Depends(require_permission("manage_tasks"))):
    db = await get_db()
    try:
        now = utcnow_iso()
        is_daily = 1 if payload.task_mode == "daily" else 0
        repeatable = 1 if payload.task_mode in ("repeatable", "daily") else 0
        preset = "none" if payload.duration_preset == "keep" else payload.duration_preset
        expires_at = resolve_expires_at(preset, payload.custom_expires_at)

        await db.execute(
            """
            INSERT INTO tasks (
                title, description, category, reward, repeatable,
                max_slots, is_daily, expires_at, is_active, created_by, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
            """,
            (
                payload.title.strip(),
                payload.description.strip(),
                payload.category,
                payload.reward,
                repeatable,
                payload.max_slots,
                is_daily,
                expires_at,
                curator["discord_id"],
                now,
            ),
        )

        extras = []
        if is_daily:
            extras.append("ежедневное")
        if payload.max_slots > 0:
            extras.append(f"лимит: {payload.max_slots} чел.")
        if expires_at:
            extras.append("с таймером")
        extra_str = f" [{', '.join(extras)}]" if extras else ""

        await log_audit(
            db,
            curator["discord_id"],
            "TASK_CREATED",
            f"Добавлено задание «{payload.title.strip()}» (+{payload.reward} Сакуры){extra_str}",
        )
        await db.commit()

        await send_discord_webhook(
            "Новое задание в Баттл-пассе!",
            f"**{payload.title.strip()}** (+{payload.reward} Сакуры){extra_str}\n"
            f"{payload.description.strip()}",
            color=0xE6193C,
        )
        return {"ok": True}
    finally:
        await db.close()


@app.put("/api/admin/tasks/{task_id}")
async def update_task(task_id: int, payload: TaskPayload, curator: dict = Depends(require_permission("manage_tasks"))):
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM tasks WHERE id = ?", (task_id,))
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Задание не найдено")

        is_daily = 1 if payload.task_mode == "daily" else 0
        repeatable = 1 if payload.task_mode in ("repeatable", "daily") else 0
        if payload.duration_preset == "keep":
            expires_at = existing["expires_at"]
        else:
            expires_at = resolve_expires_at(payload.duration_preset, payload.custom_expires_at)

        await db.execute(
            """
            UPDATE tasks
            SET title = ?, description = ?, category = ?, reward = ?,
                repeatable = ?, max_slots = ?, is_daily = ?, expires_at = ?
            WHERE id = ?
            """,
            (
                payload.title.strip(),
                payload.description.strip(),
                payload.category,
                payload.reward,
                repeatable,
                payload.max_slots,
                is_daily,
                expires_at,
                task_id,
            ),
        )
        await log_audit(
            db,
            curator["discord_id"],
            "TASK_UPDATED",
            f"Обновлено задание #{task_id} «{payload.title.strip()}»",
        )
        await db.commit()
        return {"ok": True}
    finally:
        await db.close()


@app.patch("/api/admin/tasks/{task_id}/toggle")
async def toggle_task(task_id: int, curator: dict = Depends(require_permission("manage_tasks"))):
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM tasks WHERE id = ?", (task_id,))
        task = await cur.fetchone()
        if not task:
            raise HTTPException(status_code=404, detail="Задание не найдено")
        new_active = 0 if int(task["is_active"]) == 1 else 1
        await db.execute("UPDATE tasks SET is_active = ? WHERE id = ?", (new_active, task_id))
        await log_audit(
            db,
            curator["discord_id"],
            "TASK_TOGGLED",
            f"Задание «{task['title']}» {'активировано' if new_active else 'скрыто'}",
        )
        await db.commit()
        return {"ok": True, "is_active": new_active}
    finally:
        await db.close()


@app.delete("/api/admin/tasks/{task_id}")
async def delete_task(task_id: int, curator: dict = Depends(require_permission("manage_tasks"))):
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM tasks WHERE id = ?", (task_id,))
        task = await cur.fetchone()
        if not task:
            raise HTTPException(status_code=404, detail="Задание не найдено")

        await db.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
        await log_audit(
            db,
            curator["discord_id"],
            "TASK_DELETED",
            f"Удалено задание #{task_id} «{task['title']}» (+{task['reward']} Сакуры)",
        )
        await db.commit()

        await send_discord_webhook(
            "Удалено задание Баттл-пасса",
            f"<@{curator['discord_id']}> удалил задание **«{task['title']}»** (`#{task_id}`).",
            color=0xE6193C,
        )
        return {"ok": True}
    finally:
        await db.close()


# ==========================================
# BATTLE PASS REWARDS MANAGEMENT (Custom Icon Keys up to 40 chars)
# ==========================================


class RewardPayload(BaseModel):
    title: str = Field(..., min_length=2, max_length=100)
    description: str = Field(..., min_length=2, max_length=300)
    icon: str = Field(default="prize_hanami_coin", min_length=1, max_length=64)
    required_xp: int = Field(..., ge=0, le=1000000)
    is_premium: bool = False
    badge_text: str = Field(default="", max_length=28)
    badge_color: str = Field(default="", pattern=r"^$|^#[0-9a-fA-F]{6}$")
    insert_before_tier: int | None = Field(default=None, ge=1)


@app.post("/api/admin/rewards")
async def add_reward_tier(payload: RewardPayload, curator: dict = Depends(require_permission("manage_rewards"))):
    db = await get_db()
    try:
        cur = await db.execute("SELECT COALESCE(MAX(tier), 0) AS max_tier FROM rewards")
        row = await cur.fetchone()
        max_tier = int(row["max_tier"])

        insert_pos = payload.insert_before_tier
        if insert_pos is not None and 1 <= insert_pos <= max_tier:
            target_tier = insert_pos
            # Shift existing tiers >= target_tier UP by +1 in DESC order to avoid PRIMARY KEY conflict
            higher_cur = await db.execute(
                "SELECT tier FROM rewards WHERE tier >= ? ORDER BY tier DESC",
                (target_tier,),
            )
            higher_rows = await higher_cur.fetchall()
            for r in higher_rows:
                old_t = int(r["tier"])
                await db.execute("UPDATE rewards SET tier = ? WHERE tier = ?", (old_t + 1, old_t))

            # Shift claimed_tiers >= target_tier UP by +1 so users keep claims on shifted rewards
            users_cur = await db.execute("SELECT discord_id, claimed_tiers FROM users")
            for u in await users_cur.fetchall():
                claimed = json.loads(u["claimed_tiers"] or "[]")
                new_claimed = [c + 1 if c >= target_tier else c for c in claimed]
                if new_claimed != claimed:
                    await db.execute(
                        "UPDATE users SET claimed_tiers = ? WHERE discord_id = ?",
                        (json.dumps(sorted(set(new_claimed))), u["discord_id"]),
                    )
            audit_msg = (
                f"Вставлен уровень {target_tier} перед существующими "
                f"(«{payload.title.strip()}», цена: {payload.required_xp} Сакуры)"
            )
        else:
            target_tier = max_tier + 1
            audit_msg = (
                f"Добавлен уровень {target_tier} "
                f"(«{payload.title.strip()}», цена: {payload.required_xp} Сакуры)"
            )

        badge_text = payload.badge_text.strip() if payload.is_premium else ""
        badge_color = payload.badge_color.strip() if payload.is_premium else ""
        await db.execute(
            """
            INSERT INTO rewards (tier, title, description, icon, required_xp, is_premium, badge_text, badge_color)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                target_tier,
                payload.title.strip(),
                payload.description.strip(),
                payload.icon.strip() or "prize_hanami_coin",
                payload.required_xp,
                1 if payload.is_premium else 0,
                badge_text,
                badge_color,
            ),
        )
        await log_audit(db, curator["discord_id"], "REWARD_ADDED", audit_msg)
        await db.commit()
        return {"ok": True, "tier": target_tier}
    finally:
        await db.close()


@app.put("/api/admin/rewards/{tier}")
async def update_reward_tier(tier: int, payload: RewardPayload, curator: dict = Depends(require_permission("manage_rewards"))):
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM rewards WHERE tier = ?", (tier,))
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Уровень награды не найден")

        badge_text = payload.badge_text.strip() if payload.is_premium else ""
        badge_color = payload.badge_color.strip() if payload.is_premium else ""
        await db.execute(
            """
            UPDATE rewards
            SET title = ?, description = ?, icon = ?, required_xp = ?, is_premium = ?, badge_text = ?, badge_color = ?
            WHERE tier = ?
            """,
            (
                payload.title.strip(),
                payload.description.strip(),
                payload.icon.strip() or "prize_hanami_coin",
                payload.required_xp,
                1 if payload.is_premium else 0,
                badge_text,
                badge_color,
                tier,
            ),
        )
        await log_audit(
            db,
            curator["discord_id"],
            "REWARD_UPDATED",
            f"Изменён уровень {tier}: «{payload.title.strip()}» ({payload.required_xp} Сакуры)",
        )
        await db.commit()
        return {"ok": True}
    finally:
        await db.close()


@app.delete("/api/admin/rewards/{tier}")
async def delete_reward_tier(tier: int, curator: dict = Depends(require_permission("manage_rewards"))):
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM rewards WHERE tier = ?", (tier,))
        target = await cur.fetchone()
        if not target:
            raise HTTPException(status_code=404, detail="Уровень награды не найден")

        await db.execute("DELETE FROM rewards WHERE tier = ?", (tier,))

        higher_cur = await db.execute("SELECT tier FROM rewards WHERE tier > ? ORDER BY tier ASC", (tier,))
        higher_rows = await higher_cur.fetchall()
        for r in higher_rows:
            old_t = int(r["tier"])
            await db.execute("UPDATE rewards SET tier = ? WHERE tier = ?", (old_t - 1, old_t))

        users_cur = await db.execute("SELECT discord_id, claimed_tiers FROM users")
        for u in await users_cur.fetchall():
            claimed = json.loads(u["claimed_tiers"] or "[]")
            new_claimed = []
            for c in claimed:
                if c < tier:
                    new_claimed.append(c)
                elif c > tier:
                    new_claimed.append(c - 1)
            if new_claimed != claimed:
                await db.execute(
                    "UPDATE users SET claimed_tiers = ? WHERE discord_id = ?",
                    (json.dumps(sorted(set(new_claimed))), u["discord_id"]),
                )

        await log_audit(
            db,
            curator["discord_id"],
            "REWARD_DELETED",
            f"Удалён уровень {tier} («{target['title']}») с пересчётом порядковых номеров",
        )
        await db.commit()
        return {"ok": True}
    finally:
        await db.close()


class SwapRewardsRequest(BaseModel):
    tier_a: int = Field(..., ge=1)
    tier_b: int = Field(..., ge=1)


@app.post("/api/admin/rewards/swap")
async def swap_reward_tiers(payload: SwapRewardsRequest, curator: dict = Depends(require_permission("manage_rewards"))):
    if payload.tier_a == payload.tier_b:
        return {"ok": True}

    db = await get_db()
    try:
        cur_a = await db.execute("SELECT * FROM rewards WHERE tier = ?", (payload.tier_a,))
        row_a = await cur_a.fetchone()
        cur_b = await db.execute("SELECT * FROM rewards WHERE tier = ?", (payload.tier_b,))
        row_b = await cur_b.fetchone()

        if not row_a or not row_b:
            raise HTTPException(status_code=404, detail="Один из уровней для обмена не найден")

        await db.execute(
            """
            UPDATE rewards
            SET title = ?, description = ?, icon = ?, is_premium = ?, badge_text = ?, badge_color = ?
            WHERE tier = ?
            """,
            (
                row_b["title"],
                row_b["description"],
                row_b["icon"],
                row_b["is_premium"],
                row_b["badge_text"] or "",
                row_b["badge_color"] or "",
                payload.tier_a,
            ),
        )
        await db.execute(
            """
            UPDATE rewards
            SET title = ?, description = ?, icon = ?, is_premium = ?, badge_text = ?, badge_color = ?
            WHERE tier = ?
            """,
            (
                row_a["title"],
                row_a["description"],
                row_a["icon"],
                row_a["is_premium"],
                row_a["badge_text"] or "",
                row_a["badge_color"] or "",
                payload.tier_b,
            ),
        )

        await log_audit(
            db,
            curator["discord_id"],
            "REWARDS_SWAPPED",
            f"Поменяны местами награды уровней {payload.tier_a} («{row_a['title']}») и {payload.tier_b} («{row_b['title']}»)",
        )
        await db.commit()
        return {"ok": True}
    finally:
        await db.close()


# ==========================================
# ADMINISTRATOR-ONLY ENDPOINTS
# ==========================================


class AssignRoleRequest(BaseModel):
    discord_id: str = Field(..., min_length=5, max_length=32, pattern="^[0-9]+$")
    role: str = Field(..., pattern="^(curator|admin|master|moderator)$")
    display_name: str = Field(default="", max_length=64)


@app.post("/api/owner/roles")
async def assign_role(payload: AssignRoleRequest, administrator: dict = Depends(require_administrator)):
    if payload.discord_id == administrator["discord_id"]:
        raise HTTPException(status_code=400, detail="Нельзя изменить собственную роль Administrator")

    target_role = normalize_role(payload.role)
    if target_role == "administrator":
        raise HTTPException(status_code=400, detail="Нельзя назначить роль Administrator через форму")

    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM users WHERE discord_id = ?", (payload.discord_id,))
        target = await cur.fetchone()
        now = utcnow_iso()

        if target:
            if normalize_role(target["role"]) == "administrator":
                raise HTTPException(status_code=400, detail="Нельзя понизить другого Administrator")
            await db.execute("UPDATE users SET role = ? WHERE discord_id = ?", (target_role, payload.discord_id))
            target_name = target["global_name"] or target["username"]
        else:
            target_name = payload.display_name.strip() or f"User_{payload.discord_id[-4:]}"
            avatar_url = build_discord_avatar(payload.discord_id, None)
            await db.execute(
                """
                INSERT INTO users (discord_id, username, global_name, avatar_url, role, xp, claimed_tiers, created_at, last_login)
                VALUES (?, ?, ?, ?, ?, 0, '[]', ?, ?)
                """,
                (payload.discord_id, target_name, target_name, avatar_url, target_role, now, now),
            )

        role_label = ROLE_DISPLAY.get(target_role, target_role)
        await log_audit(
            db,
            administrator["discord_id"],
            "ROLE_CHANGED",
            f"Пользователю {target_name} ({payload.discord_id}) назначена роль: {role_label}",
        )
        await db.commit()

        await send_discord_webhook(
            "Изменение прав доступа",
            f"Administrator <@{administrator['discord_id']}> назначил <@{payload.discord_id}> (`{target_name}`) роль **{role_label}**.",
            color=0xE6193C,
        )
        return {"ok": True}
    finally:
        await db.close()


class AdjustXpRequest(BaseModel):
    discord_id: str = Field(..., min_length=5, max_length=32, pattern="^[0-9]+$")
    delta: int = Field(..., ge=-5000, le=5000)
    reason: str = Field(default="Ручная корректировка Administrator", max_length=200)


@app.post("/api/owner/adjust-xp")
async def adjust_xp(payload: AdjustXpRequest, administrator: dict = Depends(require_permission("adjust_xp"))):
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM users WHERE discord_id = ?", (payload.discord_id,))
        target = await cur.fetchone()
        if not target:
            raise HTTPException(status_code=404, detail="Пользователь с таким Discord ID не найден")

        new_xp = max(0, int(target["xp"]) + payload.delta)
        await db.execute("UPDATE users SET xp = ? WHERE discord_id = ?", (new_xp, payload.discord_id))
        sign = "+" if payload.delta >= 0 else ""
        await log_audit(
            db,
            administrator["discord_id"],
            "XP_ADJUSTED",
            f"{sign}{payload.delta} Сакуры для {target['global_name']} ({payload.discord_id}). Причина: {payload.reason}",
        )
        await db.commit()
        return {"ok": True, "new_xp": new_xp}
    finally:
        await db.close()


class UpdatePermissionsRequest(BaseModel):
    permissions: dict[str, bool | None]


@app.put("/api/owner/users/{discord_id}/permissions")
async def update_user_permissions(
    discord_id: str,
    payload: UpdatePermissionsRequest,
    administrator: dict = Depends(require_administrator),
):
    if discord_id == administrator["discord_id"]:
        raise HTTPException(status_code=400, detail="Права Administrator всегда максимальны и не изменяются")

    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM users WHERE discord_id = ?", (discord_id,))
        target = await cur.fetchone()
        if not target:
            raise HTTPException(status_code=404, detail="Пользователь не найден")

        target_role = normalize_role(target["role"])
        if target_role == "administrator":
            raise HTTPException(status_code=400, detail="Нельзя изменить права другого Administrator")

        role_defaults = ROLE_DEFAULT_PERMISSIONS.get(target_role, ROLE_DEFAULT_PERMISSIONS["moderator"])
        clean_overrides: dict[str, bool] = {}
        for k, v in (payload.permissions or {}).items():
            if k not in DELEGATABLE_PERMISSIONS:
                continue
            if v is None:
                continue
            val = bool(v)
            if val != bool(role_defaults.get(k, False)):
                clean_overrides[k] = val

        await db.execute(
            "UPDATE users SET permissions = ? WHERE discord_id = ?",
            (json.dumps(clean_overrides), discord_id),
        )

        target_name = target["global_name"] or target["username"]
        if clean_overrides:
            summary_parts = [
                f"{'+' if v else '-'}{PERMISSION_LABELS.get(k, k)}" for k, v in clean_overrides.items()
            ]
            summary = ", ".join(summary_parts)
        else:
            summary = "сброшены на стандартные по роли"

        await log_audit(
            db,
            administrator["discord_id"],
            "PERMISSIONS_UPDATED",
            f"Индивидуальные права для {target_name} ({discord_id}): {summary}",
        )
        await db.commit()

        await send_discord_webhook(
            "Изменены индивидуальные права",
            f"Administrator <@{administrator['discord_id']}> обновил права для <@{discord_id}> (`{target_name}`): **{summary}**.",
            color=0xE6193C,
        )
        return {
            "ok": True,
            "custom_permissions": clean_overrides,
            "permissions": compute_effective_permissions(target_role, clean_overrides),
        }
    finally:
        await db.close()


@app.delete("/api/owner/users/{discord_id}")
async def delete_user(discord_id: str, administrator: dict = Depends(require_administrator)):
    if discord_id == administrator["discord_id"]:
        raise HTTPException(status_code=400, detail="Нельзя удалить собственного Administrator")

    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM users WHERE discord_id = ?", (discord_id,))
        target = await cur.fetchone()
        if not target:
            raise HTTPException(status_code=404, detail="Пользователь не найден")

        if normalize_role(target["role"]) == "administrator":
            raise HTTPException(status_code=400, detail="Нельзя удалить другого Administrator")

        target_name = target["global_name"] or target["username"]
        target_xp = int(target["xp"])

        await db.execute("DELETE FROM users WHERE discord_id = ?", (discord_id,))
        await log_audit(
            db,
            administrator["discord_id"],
            "USER_DELETED",
            f"Удалён пользователь {target_name} ({discord_id}, {target_xp} Сакуры) из базы и рейтинга",
        )
        await db.commit()

        await send_discord_webhook(
            "Удалён пользователь из Баттл-пасса",
            f"Administrator <@{administrator['discord_id']}> удалил <@{discord_id}> (`{target_name}`, {target_xp} Сакуры) из базы и топа.",
            color=0xE6193C,
        )
        return {"ok": True}
    finally:
        await db.close()


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
