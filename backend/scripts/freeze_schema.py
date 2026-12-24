"""Save the current tables and starter foods as the next schema version: `uv run python -m scripts.freeze_schema`.

See docs/platform/implementation.md#schema-changes. It never changes a version that exists.
"""
from platform_app import database, migrations


def main():
    current = database.current_version()
    if current.number:
        print(f"Nothing to freeze. The schema is version {current.number}.")
        return 0
    number = len(migrations.versions()) + 1
    path = migrations.FOLDER / f"{number:04}.json"
    with path.open("x", encoding="utf-8") as file:
        file.write(migrations.version_text(database.FEATURES))
    print(f"Wrote {path}\nNow add STEPS[{number}] in platform_app/migrations.py.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
