"""`python -m moviecrew.portal` — run the portal's FastAPI app under uvicorn.

Binds to 127.0.0.1 (local-only by default) on $PORT, or 8000 if unset.

To open the studio from another device (a phone), either put a tunnel in
front of it, or set $MOVIECREW_HOST to an address other devices can reach
(`0.0.0.0` for all of them). Listening beyond this machine is refused unless
$MOVIECREW_ACCESS_CODE is set: the studio has no accounts, and it can spend
money through a connected provider.
"""

from __future__ import annotations

import ipaddress
import os

import uvicorn

from .access import ENV as ACCESS_ENV, MIN_LENGTH, access_code

HOST_ENV = "MOVIECREW_HOST"


def _local_only(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def listen_host() -> str:
    """The address to bind, or SystemExit saying what is missing."""
    host = os.environ.get(HOST_ENV, "").strip() or "127.0.0.1"
    code = access_code()
    if code and len(code) < MIN_LENGTH:
        raise SystemExit(f"{ACCESS_ENV} must be at least {MIN_LENGTH} characters long.")
    if not _local_only(host) and not code:
        raise SystemExit(
            f"{HOST_ENV}={host} would let other devices open the studio with no sign-in. "
            f"Set {ACCESS_ENV} to a code of at least {MIN_LENGTH} characters, then start again."
        )
    return host


def main() -> None:
    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run("moviecrew.portal.app:app", host=listen_host(), port=port)


if __name__ == "__main__":
    main()
