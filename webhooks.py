import os
import httpx

DISCORD_WEBHOOK_URL = os.getenv("DISCORD_WEBHOOK_URL", "").strip()


async def send_discord_webhook(title: str, description: str, color: int = 0x00D2FF) -> None:
    if not DISCORD_WEBHOOK_URL:
        return
    payload = {
        "username": "Hanami Battle Pass",
        "embeds": [
            {
                "title": title,
                "description": description,
                "color": color,
                "footer": {"text": "MODERATION & CONTROL • HANAMI"},
            }
        ],
    }
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            await client.post(DISCORD_WEBHOOK_URL, json=payload)
    except Exception:
        pass
