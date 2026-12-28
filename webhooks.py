import os
import httpx


async def send_discord_webhook(title: str, description: str, color: int = 0xE6193C) -> None:
    webhook_url = os.getenv("DISCORD_WEBHOOK_URL", "").strip()
    if not webhook_url:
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
            await client.post(webhook_url, json=payload)
    except Exception:
        pass
