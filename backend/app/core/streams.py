"""Read-only session checks. Server URLs and credentials stay together on the host."""
import asyncio
import os

import httpx


def transcoding(name: str, data) -> bool:
    if name == "Plex":
        container = data["MediaContainer"]
        return any(
            item.get("Player", {}).get("state") != "paused"
            and (item.get("TranscodeSession") or {}).get("videoDecision") == "transcode"
            for item in container.get("Metadata", [])
        )
    if not isinstance(data, list):
        raise ValueError("Invalid sessions")
    return any(
        item.get("NowPlayingItem") and not (item.get("PlayState") or {}).get("IsPaused")
        and (item.get("TranscodingInfo") or {}).get("IsVideoDirect") is False
        for item in data
    )


async def _check(name, url, key):
    if not url or not key:
        return f"{name} unvollständig konfiguriert"
    path, header = ("/status/sessions", "X-Plex-Token") if name == "Plex" else ("/Sessions", "X-Emby-Token")
    try:
        async with httpx.AsyncClient(trust_env=False, timeout=3) as client:
            response = await asyncio.wait_for(client.get(
                url.rstrip("/") + path, headers={header: key, "Accept": "application/json"}
            ), timeout=4)
            response.raise_for_status()
            if transcoding(name, response.json()):
                return f"{name} transkodiert Video"
    except (httpx.HTTPError, httpx.InvalidURL, TimeoutError, ValueError, TypeError, KeyError, AttributeError):
        return f"{name} nicht prüfbar"
    return ""


async def hold_reason() -> str:
    checks = []
    for name in ("Plex", "Jellyfin"):
        prefix = "OPTIMIZARR_" + name.upper()
        url = os.getenv(prefix + "_URL", "").strip()
        token = os.getenv(prefix + "_TOKEN", "").strip()
        if url or token:
            checks.append(_check(name, url, token))
    if not checks:
        return "Kein Medienserver konfiguriert"
    return ", ".join(filter(None, await asyncio.gather(*checks)))
