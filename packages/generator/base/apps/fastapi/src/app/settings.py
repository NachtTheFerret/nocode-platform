"""What the app reads from its environment, as the other apps of the project: `.env` in
development, the variables of the host elsewhere."""

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    port: int = {{APP_PORT}}
    node_env: str = "development"
    log_level: str = "info"
    # The admin API answers whoever holds it; without it, it is closed and answers 404.
    admin_api_key: str | None = None
    database_url: str | None = None
    # The commit the app runs, set at deployment (by the tool for Dev).
    app_commit: str | None = None

    @property
    def development(self) -> bool:
        return self.node_env != "production"


settings = Settings()
