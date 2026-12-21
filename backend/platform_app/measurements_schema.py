"""Personal display units and household estimate trust."""
from platform_app.schema import Feature

SCHEMA = Feature(ddl=(
    """CREATE TABLE personal_display_preferences (
        user_id TEXT PRIMARY KEY REFERENCES users(id),
        mode TEXT NOT NULL CHECK(mode IN ('original','metric','us','weight_first'))
    )""",
    """CREATE TABLE household_measurement_settings (
        household_id TEXT PRIMARY KEY REFERENCES households(id),
        trusted_estimates INTEGER NOT NULL CHECK(trusted_estimates IN (0,1))
    )""",
))
