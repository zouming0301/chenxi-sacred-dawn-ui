"""Runtime configuration and .env loader (sanitized generic template)."""
from dataclasses import dataclass
import os
from pathlib import Path
import secrets

BASE_DIR = Path(__file__).resolve().parent.parent


def load_dotenv(env_path: Path) -> dict[str, str]:
    """Load key=value pairs from a .env file without overriding process env vars."""
    parsed: dict[str, str] = {}
    if not env_path.is_file():
        return parsed
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
            value = value[1:-1]
        if key:
            parsed[key] = value
            if key not in os.environ:
                try:
                    os.environ[key] = value
                except UnicodeEncodeError:
                    pass
    return parsed


def _env_bool(raw: str | None, default: bool = True) -> bool:
    if raw is None or raw == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class AppConfig:
    provider_mode: str
    provider_api_base: str
    provider_api_key: str
    db_path: Path
    session_secret: str
    admin_password_env: str
    site_title: str
    demo_mode: bool

    @property
    def is_mock_provider(self) -> bool:
        return self.provider_mode == "mock" or self.demo_mode


def get_config() -> AppConfig:
    dotenv_values = load_dotenv(BASE_DIR / ".env")

    def _get_env(name: str, default: str = "") -> str:
        if name in os.environ:
            return os.environ[name]
        return dotenv_values.get(name, default)

    db_raw = _get_env("STORE_DB_PATH", "data/demo_store.db")
    db_path = Path(db_raw)
    if not db_path.is_absolute():
        db_path = BASE_DIR / db_path

    secret = _get_env("SESSION_SECRET", "").strip()
    if not secret:
        secret_file = db_path.parent / ".session_secret"
        db_path.parent.mkdir(parents=True, exist_ok=True)
        if secret_file.is_file():
            secret = secret_file.read_text(encoding="utf-8").strip()
        if not secret:
            secret = secrets.token_hex(32)
            secret_file.write_text(secret, encoding="utf-8")

    provider_mode = (_get_env("PROVIDER_MODE", "mock") or "mock").strip().lower()
    demo_mode = _env_bool(
        _get_env("DEMO_MODE") if "DEMO_MODE" in os.environ or "DEMO_MODE" in dotenv_values else None,
        default=(provider_mode == "mock"),
    )

    return AppConfig(
        provider_mode=provider_mode,
        provider_api_base=_get_env("PROVIDER_API_BASE", "").strip().rstrip("/"),
        provider_api_key=_get_env("PROVIDER_API_KEY", "").strip(),
        db_path=db_path,
        session_secret=secret,
        admin_password_env=_get_env("ADMIN_PASSWORD", "").strip(),
        site_title=_get_env("SITE_TITLE", "ChenXi · Sacred Dawn").strip(),
        demo_mode=demo_mode,
    )
