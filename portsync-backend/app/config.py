"""Application configuration managed via pydantic-settings."""

from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime settings for the PortSync backend."""

    model_config = SettingsConfigDict(
        env_prefix="PORTSYNC_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "PortSync Backend"
    app_version: str = "0.2.0"
    api_v1_prefix: str = "/api/v1"
    simulation_source: Literal["SIMULATED"] = "SIMULATED"
    environment: str = "development"
    log_level: str = "INFO"

    host: str = "127.0.0.1"
    port: int = 8000

    cors_origins: list[str] = [
        "http://127.0.0.1:5173",
        "http://localhost:5173",
    ]

    default_seed: int = 20260214
    default_scenario_id: str = "goes-demo-01"
    tick_interval_seconds: float = 0.2
    default_speed: float = 1.0

    database_path: Path = Path(__file__).resolve().parents[1] / "portsync.db"


settings = Settings()
