import json
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

load_dotenv()

from auth import (  # noqa: E402
    PERMISSIONS_META,
    ROLE_DEFAULT_PERMISSIONS,
    ROLE_DISPLAY,
    VALID_PERMISSION_KEYS,
    VALID_ROLES,
    build_discord_avatar,
    enrich_user_dict,
    get_administrator_discord_id,
    get_current_user,
    get_discord_client_id,
    is_dev_mode,
    is_oauth_configured,
    normalize_role,
    require_reviewer,
    require_reward_manager,
    require_task_manager,
    require_user_manager,
    router as auth_router,
)
from database import get_db, init_db, log_audit, utcnow_iso  # noqa: E402
from webhooks import send_discord_webhook  # noqa: E402

MSK_TZ = timezone(timedelta(hours=3))

PRIZE_ICONS = [
    {"path": "/static/icons/prizes/prize_blessed.png", "label": "Роль Blessed"},
    {"path": "/static/icons/prizes/prize_elite.png", "label": "Роль Elite"},
    {"path": "/static/icons/prizes/prize_nitro.png", "label": "Discord Nitro"},
    {"path": "/static/icons/prizes/prize_tg_premium.png", "label": "Telegram Premium"},
    {"path": "/static/icons/prizes/prize_avatar_decor.png", "label": "Украшение Discord"},
    {"path": "/static/icons/prizes/prize_hanami_coin.png", "label": "Монеты Ханами"},
    {"path": "/static/icons/prizes/prize_sakura_points.png", "label": "Поинты Сакуры"},
    {"path": "/static/icons/prizes/prize_warn_clear.png", "label": "Снятие выговора"},
    {"path": "/static/icons/prizes/prize_coupon.png", "label": "Купон / Выходной"},
    {"path": "/static/icons/prizes/prize_voice_vip.png", "label": "Войс «Курилка»"},
    {"path": "/static/icons/prizes/prize_crown_role.png", "label": "Личная роль / VIP"},
    {"path": "/static/icons/prizes/prize_master_shield.png", "label": "Щит Сакуры"},
    {"path": "/static/icons/prizes/prize_mod_star.png", "label": "Щит модератора"},
]


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await init_db()
    yield


app = FastAPI(title="Hanami Moderation Battle Pass", version="4.0.0", lifespan=lifespan)
app.include_router(auth_router)

STATIC_DIR = Path(__file__).parent / "static"
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


def parse_iso_dt(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def msk_day_bounds(now_utc: datetime) -> tuple[datetime, datetime]:
    now_msk = now_utc.astimezone(MSK_TZ)
    start_msk = now_msk.replace(hour=0, minute=0, second=0, microsecond=0)
    next_msk = start_msk + timedelta(days=1)
    return start_msk.astimezone(timezone.utc), next_msk.astimezone(timezone.utc)


def compute_level(xp: int, rewards: list[dict]) -> int:
    lvl = 0
    for r in sorted(rewards, key=lambda x: int(x["tier"])):
        if xp >= int(r["required_xp"]):
            lvl = int(r["tier"])
    return lvl


def parse_claimed_tiers(raw: Optional[str]) -> list[int]:
    if not raw:
        return []
    try:
        data = json.loads(raw)
        if isinstance(data, list):
            return sorted({int(x) for x in data})
    except Exception:
        pass
    return []


def compute_expires_at(duration_preset: str, custom_expires_at: Optional[str], existing: Optional[str] = None) -> Optional[str]:
    preset = (duration_preset or "none").strip().lower()
    if preset == "keep":
        return existing
    if preset in ("none", "", "unlimited"):
        return None
    now = datetime.now(timezone.utc)
    hours_map = {
        "1h": 1,
        "3h": 3,
        "6h": 6,
        "12h": 12,
        "24h": 24,
        "48h": 48,
        "72h": 72,
        "7d": 24 * 7,
    }
    if preset in hours_map:
        return (now + timedelta(hours=hours_map[preset])).isoformat()
    if preset == "custom" and custom_expires_at:
        try:
            dt = datetime.fromisoformat(custom_expires_at)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=MSK_TZ)
            return dt.astimezone(timezone.utc).isoformat()
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Неверный формат даты окончания задания") from exc
    return None


@app.get("/")
async def index():
    return FileResponse(
        STATIC_DIR / "index.html",
        headers={"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"},
    )


@app.get("/api/config")
async def get_public_config():
    return {
        "dev_mode": is_dev_mode(),
        "oauth_configured": is_oauth_configured(),
        "discord_client_id": get_discord_client_id(),
        "permissions_meta": PERMISSIONS_META,
        "role_defaults": ROLE_DEFAULT_PERMISSIONS,
        "prize_icons": PRIZE_ICONS,
    }


@app.get("/api/state")
async def get_state(user: dict = Depends(get_current_user)):
    db = await get_db()
    try:
        now_utc = datetime.now(timezone.utc)
        day_start_utc, day_reset_utc = msk_day_bounds(now_utc)

        cur = await db.execute("SELECT * FROM rewards ORDER BY tier ASC")
        rewards = [dict(r) for r in await cur.fetchall()]

        claimed_tiers = parse_claimed_tiers(user.get("claimed_tiers"))
        user_level = compute_level(int(user["xp"]), rewards)
        user_payload = {
            "discord_id": user["discord_id"],
            "username": user["username"],
            "global_name": user["global_name"] or user["username"],
            "avatar_url": user["avatar_url"],
            "role": user["role"],
            "permissions": user["permissions"],
            "custom_permissions": user["custom_permissions"],
            "xp": int(user["xp"]),
            "level": user_level,
            "claimed_tiers": claimed_tiers,
        }

        cur = await db.execute(
            """
            SELECT s.*, t.title AS task_title, t.reward AS task_reward
            FROM submissions s
            JOIN tasks t ON t.id = s.task_id
            WHERE s.user_discord_id = ?
            ORDER BY s.created_at DESC
            LIMIT 80
            """,
            (user["discord_id"],),
        )
        my_submissions = [dict(r) for r in await cur.fetchall()]

        cur = await db.execute(
            """
            SELECT task_id, COUNT(*) AS cnt
            FROM submissions
            WHERE status IN ('pending', 'approved')
            GROUP BY task_id
            """
        )
        occupied_map = {int(r["task_id"]): int(r["cnt"]) for r in await cur.fetchall()}

        cur = await db.execute(
            """
            SELECT task_id, status, created_at
            FROM submissions
            WHERE user_discord_id = ?
            """,
            (user["discord_id"],),
        )
        user_subs_by_task: dict[int, list[dict]] = {}
        for r in await cur.fetchall():
            user_subs_by_task.setdefault(int(r["task_id"]), []).append(dict(r))

        cur = await db.execute("SELECT * FROM tasks ORDER BY is_active DESC, id DESC")
        raw_tasks = [dict(r) for r in await cur.fetchall()]

        tasks_payload = []
        for t in raw_tasks:
            tid = int(t["id"])
            exp_dt = parse_iso_dt(t.get("expires_at"))
            is_expired = bool(exp_dt and now_utc >= exp_dt)
            max_slots = int(t.get("max_slots") or 0)
            occupied = occupied_map.get(tid, 0)
            slots_left = max(0, max_slots - occupied) if max_slots > 0 else 0
            is_daily = int(t.get("is_daily") or 0)
            repeatable = int(t.get("repeatable") or 0)

            my_task_subs = user_subs_by_task.get(tid, [])
            has_pending = any(s["status"] == "pending" for s in my_task_subs)
            has_approved = any(s["status"] == "approved" for s in my_task_subs)
            has_today_sub = False
            if is_daily:
                for s in my_task_subs:
                    if s["status"] in ("pending", "approved"):
                        sdt = parse_iso_dt(s["created_at"])
                        if sdt and sdt >= day_start_utc:
                            has_today_sub = True
                            break

            can_submit = True
            block_reason = ""
            if int(t["is_active"]) != 1:
                can_submit = False
                block_reason = "Скрыто"
            elif is_expired:
                can_submit = False
                block_reason = "Срок истёк"
            elif max_slots > 0 and slots_left <= 0:
                can_submit = False
                block_reason = "Мест нет"
            elif has_pending:
                can_submit = False
                block_reason = "На проверке"
            elif is_daily and has_today_sub:
                can_submit = False
                block_reason = "Выполнено сегодня"
            elif not is_daily and not repeatable and has_approved:
                can_submit = False
                block_reason = "Уже выполнено"

            tasks_payload.append(
                {
                    **t,
                    "occupied_slots": occupied,
                    "slots_left": slots_left,
                    "is_expired": is_expired,
                    "daily_reset_at": day_reset_utc.isoformat() if is_daily else None,
                    "can_submit": can_submit,
                    "block_reason": block_reason,
                }
            )

        # Leaderboard: strictly ONLY moderators (Administrator, Curator, Master are excluded)
        cur = await db.execute(
            """
            SELECT discord_id, username, global_name, avatar_url, role, xp
            FROM users
            WHERE LOWER(role) = 'moderator'
            ORDER BY xp DESC, created_at ASC
            LIMIT 50
            """
        )
        leaderboard = []
        for r in await cur.fetchall():
            item = dict(r)
            item["role"] = normalize_role(item.get("role"))
            item["xp"] = int(item["xp"])
            item["level"] = compute_level(item["xp"], rewards)
            leaderboard.append(item)

        perms = user["permissions"]
        has_any_staff = any(
            perms.get(k) for k in ("review_submissions", "manage_tasks", "manage_rewards", "manage_users", "view_audit")
        )
        admin_payload = None
        if has_any_staff:
            submissions_queue = []
            if perms.get("review_submissions"):
                cur = await db.execute(
                    """
                    SELECT s.*, t.title AS task_title, t.reward AS task_reward,
                           u.global_name AS user_global_name, u.username AS user_username,
                           u.avatar_url AS user_avatar_url
                    FROM submissions s
                    JOIN tasks t ON t.id = s.task_id
                    JOIN users u ON u.discord_id = s.user_discord_id
                    ORDER BY CASE WHEN s.status = 'pending' THEN 0 ELSE 1 END, s.created_at DESC
                    LIMIT 120
                    """
                )
                submissions_queue = [dict(r) for r in await cur.fetchall()]

            users_list = []
            if perms.get("manage_users"):
                cur = await db.execute(
                    """
                    SELECT * FROM users
                    ORDER BY CASE role
                        WHEN 'administrator' THEN 0
                        WHEN 'curator' THEN 1
                        WHEN 'master' THEN 2
                        ELSE 3
                    END, xp DESC, created_at ASC
                    """
                )
                for r in await cur.fetchall():
                    u = enrich_user_dict(dict(r))
                    u["xp"] = int(u["xp"])
                    u["level"] = compute_level(u["xp"], rewards)
                    users_list.append(u)

            audit_logs = []
            if perms.get("view_audit") or perms.get("manage_users"):
                cur = await db.execute("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100")
                audit_logs = [dict(r) for r in await cur.fetchall()]

            admin_payload = {
                "submissions": submissions_queue,
                "users": users_list,
                "audit_logs": audit_logs,
            }

        return {
            "user": user_payload,
            "tasks": tasks_payload,
            "rewards": rewards,
            "leaderboard": leaderboard,
            "my_submissions": my_submissions,
            "prize_icons": PRIZE_ICONS,
            "permissions_meta": PERMISSIONS_META,
            "role_defaults": ROLE_DEFAULT_PERMISSIONS,
            "admin": admin_payload,
        }
    finally:
        await db.close()


# ==========================================
# REWARDS: CLAIM & MANAGE (WITH INSERT BEFORE)
# ==========================================

class RewardPayload(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    description: str = Field("", max_length=300)
    icon: str = Field("/static/icons/prizes/prize_sakura_points.png", max_length=256)
    required_xp: int = Field(..., ge=0, le=1000000)
    is_premium: bool = False
    insert_before_tier: Optional[int] = Field(None, ge=1, le=1000)


class SwapRewardsRequest(BaseModel):
    tier_a: int = Field(..., ge=1)
    tier_b: int = Field(..., ge=1)


@app.post("/api/rewards/{tier}/claim")
async def claim_reward(tier: int, user: dict = Depends(get_current_user)):
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM rewards WHERE tier = ?", (tier,))
        reward = await cur.fetchone()
        if not reward:
            raise HTTPException(status_code=404, detail="Уровень награды не найден")

        cur = await db.execute("SELECT xp, claimed_tiers FROM users WHERE discord_id = ?", (user["discord_id"],))
        urow = await cur.fetchone()
        xp = int(urow["xp"])
        claimed = parse_claimed_tiers(urow["claimed_tiers"])

        if tier in claimed:
            raise HTTPException(status_code=400, detail="Эта награда уже получена")
        if xp < int(reward["required_xp"]):
            raise HTTPException(status_code=400, detail="Недостаточно Сакуры для получения этой награды")

        claimed.append(tier)
        claimed = sorted(set(claimed))
        await db.execute(
            "UPDATE users SET claimed_tiers = ? WHERE discord_id = ?",
            (json.dumps(claimed), user["discord_id"]),
        )
        await log_audit(
            db,
            user["discord_id"],
            "REWARD_CLAIMED",
            f"Получена награда уровня {tier}: «{reward['title']}»",
        )
        await db.commit()

        await send_discord_webhook(
            "Получена награда Баттл-пасса",
            f"<@{user['discord_id']}> забрал награду **Ур. {tier} — {reward['title']}** ({reward['required_xp']} Сакуры).",
            color=0xFF5CA8 if reward["is_premium"] else 0xE6193C,
        )
        return {"ok": True, "claimed_tiers": claimed}
    finally:
        await db.close()


@app.post("/api/admin/rewards")
async def create_reward(payload: RewardPayload, actor: dict = Depends(require_reward_manager)):
    db = await get_db()
    try:
        cur = await db.execute("SELECT COALESCE(MAX(tier), 0) AS max_tier FROM rewards")
        max_tier = int((await cur.fetchone())["max_tier"])

        insert_before = payload.insert_before_tier
        if insert_before is not None and 1 <= insert_before <= max_tier:
            target_tier = insert_before
            await db.execute("UPDATE rewards SET tier = tier + 100000 WHERE tier >= ?", (target_tier,))
            await db.execute("UPDATE rewards SET tier = tier - 99999 WHERE tier >= ?", (target_tier + 100000,))

            ucur = await db.execute("SELECT discord_id, claimed_tiers FROM users")
            for urow in await ucur.fetchall():
                claimed = parse_claimed_tiers(urow["claimed_tiers"])
                if any(t >= target_tier for t in claimed):
                    shifted = [t + 1 if t >= target_tier else t for t in claimed]
                    await db.execute(
                        "UPDATE users SET claimed_tiers = ? WHERE discord_id = ?",
                        (json.dumps(shifted), urow["discord_id"]),
                    )

            await db.execute(
                """
                INSERT INTO rewards (tier, title, description, icon, required_xp, is_premium)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    target_tier,
                    payload.title.strip(),
                    payload.description.strip(),
                    payload.icon.strip() or "/static/icons/prizes/prize_sakura_points.png",
                    int(payload.required_xp),
                    1 if payload.is_premium else 0,
                ),
            )
            await log_audit(
                db,
                actor["discord_id"],
                "REWARD_INSERTED",
                f"Вставлен новый уровень {target_tier} (перед прежним ур. {target_tier}): «{payload.title.strip()}» ({payload.required_xp} Сакуры)",
            )
            await db.commit()

            await send_discord_webhook(
                "Вставлен уровень Баттл-пасса",
                f"<@{actor['discord_id']}> вставил **Ур. {target_tier} — {payload.title.strip()}** ({payload.required_xp} Сакуры). Последующие уровни сдвинуты.",
                color=0x22D3B7,
            )
            return {"ok": True, "tier": target_tier, "inserted_before": True}

        new_tier = max_tier + 1
        await db.execute(
            """
            INSERT INTO rewards (tier, title, description, icon, required_xp, is_premium)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                new_tier,
                payload.title.strip(),
                payload.description.strip(),
                payload.icon.strip() or "/static/icons/prizes/prize_sakura_points.png",
                int(payload.required_xp),
                1 if payload.is_premium else 0,
            ),
        )
        await log_audit(
            db,
            actor["discord_id"],
            "REWARD_CREATED",
            f"Добавлен уровень {new_tier}: «{payload.title.strip()}» ({payload.required_xp} Сакуры)",
        )
        await db.commit()
        return {"ok": True, "tier": new_tier, "inserted_before": False}
    finally:
        await db.close()


@app.put("/api/admin/rewards/{tier}")
async def update_reward(tier: int, payload: RewardPayload, actor: dict = Depends(require_reward_manager)):
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM rewards WHERE tier = ?", (tier,))
        if not await cur.fetchone():
            raise HTTPException(status_code=404, detail="Уровень не найден")

        await db.execute(
            """
            UPDATE rewards
            SET title = ?, description = ?, icon = ?, required_xp = ?, is_premium = ?
            WHERE tier = ?
            """,
            (
                payload.title.strip(),
                payload.description.strip(),
                payload.icon.strip() or "/static/icons/prizes/prize_sakura_points.png",
                int(payload.required_xp),
                1 if payload.is_premium else 0,
                tier,
            ),
        )
        await log_audit(
            db,
            actor["discord_id"],
            "REWARD_UPDATED",
            f"Обновлён уровень {tier}: «{payload.title.strip()}» ({payload.required_xp} Сакуры)",
        )
        await db.commit()
        return {"ok": True}
    finally:
        await db.close()


@app.delete("/api/admin/rewards/{tier}")
async def delete_reward(tier: int, actor: dict = Depends(require_reward_manager)):
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM rewards WHERE tier = ?", (tier,))
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Уровень не найден")

        await db.execute("DELETE FROM rewards WHERE tier = ?", (tier,))
        await db.execute("UPDATE rewards SET tier = tier + 100000 WHERE tier > ?", (tier,))
        await db.execute("UPDATE rewards SET tier = tier - 100001 WHERE tier > ?", (tier + 100000,))

        ucur = await db.execute("SELECT discord_id, claimed_tiers FROM users")
        for urow in await ucur.fetchall():
            claimed = parse_claimed_tiers(urow["claimed_tiers"])
            if any(t >= tier for t in claimed):
                adjusted = [t - 1 if t > tier else t for t in claimed if t != tier]
                await db.execute(
                    "UPDATE users SET claimed_tiers = ? WHERE discord_id = ?",
                    (json.dumps(adjusted), urow["discord_id"]),
                )

        await log_audit(
            db,
            actor["discord_id"],
            "REWARD_DELETED",
            f"Удалён уровень {tier}: «{existing['title']}»",
        )
        await db.commit()
        return {"ok": True}
    finally:
        await db.close()


@app.post("/api/admin/rewards/swap")
async def swap_rewards(payload: SwapRewardsRequest, actor: dict = Depends(require_reward_manager)):
    if payload.tier_a == payload.tier_b:
        return {"ok": True}
    db = await get_db()
    try:
        cur_a = await db.execute("SELECT * FROM rewards WHERE tier = ?", (payload.tier_a,))
        row_a = await cur_a.fetchone()
        cur_b = await db.execute("SELECT * FROM rewards WHERE tier = ?", (payload.tier_b,))
        row_b = await cur_b.fetchone()
        if not row_a or not row_b:
            raise HTTPException(status_code=404, detail="Один из уровней не найден")

        await db.execute(
            """
            UPDATE rewards
            SET title = ?, description = ?, icon = ?, required_xp = ?, is_premium = ?
            WHERE tier = ?
            """,
            (row_b["title"], row_b["description"], row_b["icon"], row_b["required_xp"], row_b["is_premium"], payload.tier_a),
        )
        await db.execute(
            """
            UPDATE rewards
            SET title = ?, description = ?, icon = ?, required_xp = ?, is_premium = ?
            WHERE tier = ?
            """,
            (row_a["title"], row_a["description"], row_a["icon"], row_a["required_xp"], row_a["is_premium"], payload.tier_b),
        )
        await log_audit(
            db,
            actor["discord_id"],
            "REWARDS_SWAPPED",
            f"Поменяны местами уровни {payload.tier_a} и {payload.tier_b}",
        )
        await db.commit()
        return {"ok": True}
    finally:
        await db.close()


# ==========================================
# TASKS & SUBMISSIONS
# ==========================================

class SubmitTaskRequest(BaseModel):
    proof: str = Field(..., min_length=2, max_length=500)
    comment: str = Field("", max_length=500)


class ReviewSubmissionRequest(BaseModel):
    action: str = Field(..., pattern="^(approve|reject)$")
    review_note: str = Field("", max_length=400)


class TaskPayload(BaseModel):
    title: str = Field(..., min_length=2, max_length=140)
    description: str = Field(..., min_length=2, max_length=600)
    category: str = Field("chat", pattern="^(reports|calls|voice|chat|special)$")
    reward: int = Field(..., ge=1, le=50000)
    task_mode: str = Field("repeatable", pattern="^(once|repeatable|daily)$")
    max_slots: int = Field(0, ge=0, le=10000)
    duration_preset: str = Field("none", max_length=32)
    custom_expires_at: Optional[str] = None


@app.post("/api/tasks/{task_id}/submit")
async def submit_task(task_id: int, payload: SubmitTaskRequest, user: dict = Depends(get_current_user)):
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM tasks WHERE id = ?", (task_id,))
        task = await cur.fetchone()
        if not task or int(task["is_active"]) != 1:
            raise HTTPException(status_code=404, detail="Задание не найдено или неактивно")

        now_utc = datetime.now(timezone.utc)
        exp_dt = parse_iso_dt(task["expires_at"])
        if exp_dt and now_utc >= exp_dt:
            raise HTTPException(status_code=400, detail="Срок действия задания истёк")

        max_slots = int(task["max_slots"] or 0)
        if max_slots > 0:
            scur = await db.execute(
                "SELECT COUNT(*) AS cnt FROM submissions WHERE task_id = ? AND status IN ('pending', 'approved')",
                (task_id,),
            )
            if int((await scur.fetchone())["cnt"]) >= max_slots:
                raise HTTPException(status_code=400, detail="Все места на это задание уже заняты")

        pcur = await db.execute(
            "SELECT id FROM submissions WHERE task_id = ? AND user_discord_id = ? AND status = 'pending'",
            (task_id, user["discord_id"]),
        )
        if await pcur.fetchone():
            raise HTTPException(status_code=400, detail="У вас уже есть заявка по этому заданию на проверке")

        is_daily = int(task["is_daily"] or 0)
        repeatable = int(task["repeatable"] or 0)
        if is_daily:
            day_start_utc, _ = msk_day_bounds(now_utc)
            dcur = await db.execute(
                "SELECT created_at FROM submissions WHERE task_id = ? AND user_discord_id = ? AND status IN ('pending', 'approved')",
                (task_id, user["discord_id"]),
            )
            for row in await dcur.fetchall():
                sdt = parse_iso_dt(row["created_at"])
                if sdt and sdt >= day_start_utc:
                    raise HTTPException(status_code=400, detail="Ежедневное задание уже выполнено сегодня")
        elif not repeatable:
            acur = await db.execute(
                "SELECT id FROM submissions WHERE task_id = ? AND user_discord_id = ? AND status = 'approved'",
                (task_id, user["discord_id"]),
            )
            if await acur.fetchone():
                raise HTTPException(status_code=400, detail="Это разовое задание уже выполнено")

        await db.execute(
            """
            INSERT INTO submissions (task_id, user_discord_id, proof, comment, status, created_at)
            VALUES (?, ?, ?, ?, 'pending', ?)
            """,
            (task_id, user["discord_id"], payload.proof.strip(), payload.comment.strip(), utcnow_iso()),
        )
        await db.commit()

        await send_discord_webhook(
            "Новый отчёт по заданию",
            f"<@{user['discord_id']}> сдал отчёт по заданию **«{task['title']}»** (+{task['reward']} Сакуры).\nПруф: {payload.proof.strip()}",
            color=0xFF5CA8,
        )
        return {"ok": True}
    finally:
        await db.close()


@app.post("/api/admin/submissions/{sub_id}/review")
async def review_submission(
    sub_id: int,
    payload: ReviewSubmissionRequest,
    reviewer: dict = Depends(require_reviewer),
):
    db = await get_db()
    try:
        cur = await db.execute(
            """
            SELECT s.*, t.title AS task_title, t.reward AS task_reward
            FROM submissions s
            JOIN tasks t ON t.id = s.task_id
            WHERE s.id = ?
            """,
            (sub_id,),
        )
        sub = await cur.fetchone()
        if not sub:
            raise HTTPException(status_code=404, detail="Заявка не найдена")
        if sub["status"] != "pending":
            raise HTTPException(status_code=400, detail="Эта заявка уже проверена")

        new_status = "approved" if payload.action == "approve" else "rejected"
        now = utcnow_iso()
        await db.execute(
            """
            UPDATE submissions
            SET status = ?, reviewer_discord_id = ?, review_note = ?, reviewed_at = ?
            WHERE id = ?
            """,
            (new_status, reviewer["discord_id"], payload.review_note.strip(), now, sub_id),
        )

        if new_status == "approved":
            await db.execute(
                "UPDATE users SET xp = xp + ? WHERE discord_id = ?",
                (int(sub["task_reward"]), sub["user_discord_id"]),
            )
            await log_audit(
                db,
                reviewer["discord_id"],
                "SUBMISSION_APPROVED",
                f"Одобрена заявка #{sub_id} ({sub['user_discord_id']}): «{sub['task_title']}» (+{sub['task_reward']} Сакуры)",
            )
        else:
            await log_audit(
                db,
                reviewer["discord_id"],
                "SUBMISSION_REJECTED",
                f"Отклонена заявка #{sub_id} ({sub['user_discord_id']}): «{sub['task_title']}». Причина: {payload.review_note.strip() or 'не указана'}",
            )

        await db.commit()

        role_label = ROLE_DISPLAY.get(reviewer["role"], reviewer["role"])
        await send_discord_webhook(
            "Заявка одобрена" if new_status == "approved" else "Заявка отклонена",
            f"**{role_label}** <@{reviewer['discord_id']}> {'одобрил' if new_status == 'approved' else 'отклонил'} отчёт <@{sub['user_discord_id']}> по заданию **«{sub['task_title']}»**.",
            color=0x22D3B7 if new_status == "approved" else 0xE6193C,
        )
        return {"ok": True, "status": new_status}
    finally:
        await db.close()


@app.post("/api/admin/tasks")
async def create_task(payload: TaskPayload, actor: dict = Depends(require_task_manager)):
    is_daily = 1 if payload.task_mode == "daily" else 0
    repeatable = 1 if payload.task_mode in ("repeatable", "daily") else 0
    expires_at = compute_expires_at(payload.duration_preset, payload.custom_expires_at)

    db = await get_db()
    try:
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
                int(payload.reward),
                repeatable,
                int(payload.max_slots),
                is_daily,
                expires_at,
                actor["discord_id"],
                utcnow_iso(),
            ),
        )
        await log_audit(
            db,
            actor["discord_id"],
            "TASK_CREATED",
            f"Создано задание «{payload.title.strip()}» (+{payload.reward} Сакуры)",
        )
        await db.commit()
        return {"ok": True}
    finally:
        await db.close()


@app.put("/api/admin/tasks/{task_id}")
async def update_task(task_id: int, payload: TaskPayload, actor: dict = Depends(require_task_manager)):
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM tasks WHERE id = ?", (task_id,))
        existing = await cur.fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Задание не найдено")

        is_daily = 1 if payload.task_mode == "daily" else 0
        repeatable = 1 if payload.task_mode in ("repeatable", "daily") else 0
        expires_at = compute_expires_at(payload.duration_preset, payload.custom_expires_at, existing=existing["expires_at"])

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
                int(payload.reward),
                repeatable,
                int(payload.max_slots),
                is_daily,
                expires_at,
                task_id,
            ),
        )
        await log_audit(
            db,
            actor["discord_id"],
            "TASK_UPDATED",
            f"Обновлено задание #{task_id} «{payload.title.strip()}» (+{payload.reward} Сакуры)",
        )
        await db.commit()
        return {"ok": True}
    finally:
        await db.close()


@app.patch("/api/admin/tasks/{task_id}/toggle")
async def toggle_task(task_id: int, actor: dict = Depends(require_task_manager)):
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
            actor["discord_id"],
            "TASK_TOGGLED",
            f"Задание «{task['title']}» {'активировано' if new_active else 'скрыто'}",
        )
        await db.commit()
        return {"ok": True, "is_active": new_active}
    finally:
        await db.close()


@app.delete("/api/admin/tasks/{task_id}")
async def delete_task(task_id: int, actor: dict = Depends(require_task_manager)):
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM tasks WHERE id = ?", (task_id,))
        task = await cur.fetchone()
        if not task:
            raise HTTPException(status_code=404, detail="Задание не найдено")

        await db.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
        await log_audit(
            db,
            actor["discord_id"],
            "TASK_DELETED",
            f"Удалено задание #{task_id} «{task['title']}» (+{task['reward']} Сакуры)",
        )
        await db.commit()

        await send_discord_webhook(
            "Удалено задание Баттл-пасса",
            f"<@{actor['discord_id']}> удалил задание **«{task['title']}»** (`#{task_id}`).",
            color=0xE6193C,
        )
        return {"ok": True}
    finally:
        await db.close()


# ==========================================
# USER ROLES, GRANULAR PERMISSIONS & XP
# ==========================================

class AssignRoleRequest(BaseModel):
    discord_id: str = Field(..., min_length=4, max_length=32)
    display_name: str = Field("", max_length=80)
    role: str = Field("moderator")
    custom_permissions: dict[str, Optional[bool]] = Field(default_factory=dict)


class UpdateUserPermissionsRequest(BaseModel):
    role: Optional[str] = None
    custom_permissions: dict[str, Optional[bool]] = Field(default_factory=dict)


class AdjustXpRequest(BaseModel):
    discord_id: str = Field(..., min_length=4, max_length=32)
    delta: int = Field(..., ge=-100000, le=100000)
    reason: str = Field("", max_length=300)


def sanitize_permission_overrides(raw: dict[str, Optional[bool]]) -> dict[str, bool]:
    clean: dict[str, bool] = {}
    for k, v in (raw or {}).items():
        if k in VALID_PERMISSION_KEYS and isinstance(v, bool):
            clean[k] = v
    return clean


def format_perms_diff(custom_map: dict[str, bool]) -> str:
    if not custom_map:
        return "по умолчанию роли"
    labels = {p["key"]: p["short"] for p in PERMISSIONS_META}
    parts = [f"{'+' if v else '-'}{labels.get(k, k)}" for k, v in custom_map.items()]
    return ", ".join(parts)


@app.post("/api/owner/roles")
async def assign_role(payload: AssignRoleRequest, actor: dict = Depends(require_user_manager)):
    did = payload.discord_id.strip()
    if not did.isdigit():
        raise HTTPException(status_code=400, detail="Discord ID должен состоять только из цифр")

    target_role = normalize_role(payload.role)
    if target_role not in VALID_ROLES:
        raise HTTPException(status_code=400, detail="Неизвестная роль")

    main_admin_id = get_administrator_discord_id()
    if main_admin_id and did == main_admin_id and target_role != "administrator":
        raise HTTPException(status_code=400, detail="Нельзя понизить главного Administrator из конфигурации")
    if did == actor["discord_id"] and target_role != "administrator" and actor["role"] == "administrator":
        raise HTTPException(status_code=400, detail="Нельзя понизить самого себя")

    clean_custom = {} if target_role == "administrator" else sanitize_permission_overrides(payload.custom_permissions)
    custom_json = json.dumps(clean_custom, ensure_ascii=False)
    now = utcnow_iso()

    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM users WHERE discord_id = ?", (did,))
        existing = await cur.fetchone()
        if existing:
            name_to_use = payload.display_name.strip() or existing["global_name"] or existing["username"]
            await db.execute(
                """
                UPDATE users
                SET role = ?, custom_permissions = ?, global_name = ?
                WHERE discord_id = ?
                """,
                (target_role, custom_json, name_to_use, did),
            )
        else:
            name_to_use = payload.display_name.strip() or f"User_{did[-4:]}"
            avatar_url = build_discord_avatar(did, None)
            await db.execute(
                """
                INSERT INTO users (
                    discord_id, username, global_name, avatar_url, role,
                    custom_permissions, xp, claimed_tiers, created_at, last_login
                )
                VALUES (?, ?, ?, ?, ?, ?, 0, '[]', ?, ?)
                """,
                (did, name_to_use, name_to_use, avatar_url, target_role, custom_json, now, now),
            )

        role_label = ROLE_DISPLAY.get(target_role, target_role)
        perms_desc = format_perms_diff(clean_custom)
        await log_audit(
            db,
            actor["discord_id"],
            "ROLE_ASSIGNED",
            f"Назначена роль {role_label} пользователю {name_to_use} ({did}). Индивидуальные права: {perms_desc}",
        )
        await db.commit()

        await send_discord_webhook(
            "Обновлены права пользователя",
            f"<@{actor['discord_id']}> назначил <@{did}> роль **{role_label}** (права: `{perms_desc}`).",
            color=0xFF5CA8 if target_role == "master" else 0x22D3B7,
        )
        return {"ok": True, "role": target_role, "custom_permissions": clean_custom}
    finally:
        await db.close()


@app.put("/api/owner/users/{discord_id}/permissions")
async def update_user_permissions(
    discord_id: str,
    payload: UpdateUserPermissionsRequest,
    actor: dict = Depends(require_user_manager),
):
    did = discord_id.strip()
    db = await get_db()
    try:
        cur = await db.execute("SELECT * FROM users WHERE discord_id = ?", (did,))
        target = await cur.fetchone()
        if not target:
            raise HTTPException(status_code=404, detail="Пользователь не найден")

        new_role = normalize_role(payload.role) if payload.role is not None else normalize_role(target["role"])
        main_admin_id = get_administrator_discord_id()

        if main_admin_id and did == main_admin_id and new_role != "administrator":
            raise HTTPException(status_code=400, detail="Нельзя изменить роль главного Administrator")
        if did == actor["discord_id"] and new_role != "administrator" and actor["role"] == "administrator":
            raise HTTPException(status_code=400, detail="Нельзя снять права Administrator с самого себя")

        clean_custom = {} if new_role == "administrator" else sanitize_permission_overrides(payload.custom_permissions)
        custom_json = json.dumps(clean_custom, ensure_ascii=False)

        await db.execute(
            "UPDATE users SET role = ?, custom_permissions = ? WHERE discord_id = ?",
            (new_role, custom_json, did),
        )

        target_name = target["global_name"] or target["username"]
        role_label = ROLE_DISPLAY.get(new_role, new_role)
        perms_desc = format_perms_diff(clean_custom)
        await log_audit(
            db,
            actor["discord_id"],
            "USER_PERMISSIONS_UPDATED",
            f"Изменены права для {target_name} ({did}): роль {role_label}, индивидуальные права: {perms_desc}",
        )
        await db.commit()

        await send_discord_webhook(
            "Изменены права пользователя",
            f"<@{actor['discord_id']}> обновил права <@{did}> (`{target_name}`): роль **{role_label}**, права: `{perms_desc}`.",
            color=0xFF5CA8 if new_role == "master" else 0xE6193C,
        )

        cur = await db.execute("SELECT * FROM users WHERE discord_id = ?", (did,))
        updated = enrich_user_dict(dict(await cur.fetchone()))
        return {"ok": True, "user": updated}
    finally:
        await db.close()


@app.post("/api/owner/adjust-xp")
async def adjust_xp(payload: AdjustXpRequest, actor: dict = Depends(require_user_manager)):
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
            actor["discord_id"],
            "XP_ADJUSTED",
            f"{sign}{payload.delta} Сакуры для {target['global_name']} ({payload.discord_id}). Причина: {payload.reason}",
        )
        await db.commit()
        return {"ok": True, "new_xp": new_xp}
    finally:
        await db.close()


@app.delete("/api/owner/users/{discord_id}")
async def delete_user(discord_id: str, actor: dict = Depends(require_user_manager)):
    if discord_id == actor["discord_id"]:
        raise HTTPException(status_code=400, detail="Нельзя удалить собственного аккаунта")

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
            actor["discord_id"],
            "USER_DELETED",
            f"Удалён пользователь {target_name} ({discord_id}, {target_xp} Сакуры) из базы и рейтинга",
        )
        await db.commit()

        await send_discord_webhook(
            "Удалён пользователь из Баттл-пасса",
            f"<@{actor['discord_id']}> удалил <@{discord_id}> (`{target_name}`, {target_xp} Сакуры) из базы и топа.",
            color=0xE6193C,
        )
        return {"ok": True}
    finally:
        await db.close()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
