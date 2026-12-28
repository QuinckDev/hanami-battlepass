import os
import httpx


async def send_discord_webhook(title: str, description: str, color: int = 0xE6193C) -> None:
    url = os.getenv("DISCORD_WEBHOOK_URL", "").strip()
    if not url:
        return
    payload = {
        "embeds": [
            {
                "title": title,
                "description": description,
                "color": color,
                "footer": {"text": "Hanami Moderation Battle Pass"},
            }
        ]
    }
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            await client.post(url, json=payload)
    except Exception:
        pass
