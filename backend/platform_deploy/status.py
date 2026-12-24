"""One look at the whole installation, without secrets."""
from platform_deploy import app, processes
from platform_deploy.installation import read_json
from platform_deploy.problems import DONE, FAILED, TOO_OLD
from platform_deploy.releases import admin, is_complete


def status(installation):
    """Returns the lines to print and the exit code."""
    record = installation.record()
    pair = record["pairs"][-1]
    database = installation.database(pair)
    lines = [("release", pair["release"]), ("database", database), ("version", pair["version"])]
    if not is_complete(installation.release(pair)):
        lines.append(("release_problem", "it is missing or unfinished"))
    if not database.is_file():
        lines.append(("database_problem", "the file is missing"))
    if "before" in record:
        lines.append(("unconfirmed", "the last change has not been seen to work yet"))
    if "note" in record:
        lines.append(("note", record["note"]))
    if installation.busy():
        lines.append(("command", "another command is running"))
    lines += [("linux_started", processes.linux_started()),
              ("keeper", "running" if installation.kept_running() else "not running")]

    told = read_json(installation.run / "supervisor.json") or {}
    health, app_problem = app.health(installation, pair, installation.settings.port)
    lines.append(("app", _state(installation, told, "app", app_problem)))
    if installation.settings.sends:
        worker_problem = app.worker_problem(installation, pair)
        lines.append(("worker", _state(installation, told, "worker", worker_problem)))
    else:
        worker_problem = None
        lines.append(("worker", "off, because local AI is off"))
    registration = "unknown" if not health else "open" if health["registration_open"] else "closed"
    lines += [("local_ai", "on" if installation.settings.sends else "off"), ("registration", registration),
              ("address", f"http://127.0.0.1:{installation.settings.port}")]

    code, found = admin(installation, pair["release"], "status", "--archives", installation.archives,
                        "--max-age-hours", str(installation.settings.max_age_hours))
    lines += [("backup", found.get("archive", "none")), ("backup_age_hours", found.get("age_hours", "none"))]
    if "damaged" in found:
        lines.append(("backup_damaged", found["damaged"]))
    if code == TOO_OLD:
        lines.append(("backup_problem", f"no good backup is at most {installation.settings.max_age_hours} hours old"))
    elif code != DONE:
        lines.append(("backup_problem", f"the backups cannot be checked ({code})"))
    last = read_json(installation.run / "backup.json") or {}
    if last.get("problem"):
        lines.append(("backup_failed", f"{last['tried']} {last['problem']}"))

    if app_problem or worker_problem or not installation.kept_running():
        return lines, FAILED
    return lines, code if code in (DONE, TOO_OLD) else FAILED


def _state(installation, told, name, problem):
    found = told.get(name) or {}
    if not problem:
        return f"running since {found.get('since') or 'an unknown time'}"
    if installation.stopped():
        return "stopped"
    if not installation.kept_running():
        return "down: nothing keeps it running"
    return f"down: {found.get('reason') or problem}"
