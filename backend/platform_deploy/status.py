"""One look at the whole installation, without secrets."""
from platform_deploy import app, copies, domain, nights, offers, processes
from platform_deploy.installation import read_json
from platform_deploy.upstream import VERSIONS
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

    lines += _second_folder(installation) + _nights(installation, record)
    of_domain, address_down = domain.status(installation, pair)
    lines += of_domain

    if app_problem or worker_problem or address_down or not installation.kept_running():
        return lines, FAILED
    return lines, code if code in (DONE, TOO_OLD) else FAILED


def _second_folder(installation):
    """From what the copying noted, because a folder that does not answer would hold this up."""
    if not installation.settings.copies:
        return []
    found = copies.noted(installation)
    newest = found.get("newest")
    lines = [("copies", f"{installation.settings.copies}, the newest of {newest['created_at']}" if newest
              else installation.settings.copies)]
    if problem := copies.problem(installation):
        lines.append(("copies_problem", problem))
    if found.get("same_disk"):
        lines.append(("copies_note", "this folder is on the same file system as the installation, so one disk holds both"))
    return lines


def _nights(installation, record):
    pair = record["pairs"][-1]
    settings = installation.settings
    if not settings.nightly:
        return _last_request(installation)
    state, minute = nights.read(installation), settings.nightly_minute
    lines = [("nightly", f"{'only looks and installs nothing' if settings.looks_only else 'on'}, each night at {minute // 60:02}:{minute % 60:02}")]
    if lacks := offers.lacks(installation):
        lines.append(("nightly_problem", ". ".join(lacks)))
    lines.append(("last_night", _last_night(installation, state, minute)))
    waits = state.get("waits") or {}
    is_offered = offers.is_offered(installation, settings, waits, record)
    if is_offered or (waits and waits.get("changes_database", True) and waits["version"] > _version_of(installation, pair)):
        why = (f"changes the database from version {waits['from']} to {waits['version']}, so no night installs it"
               if waits.get("changes_database", True) else "is newer than the release in use")
        how = "Install it in Settings or by hand" if is_offered and not lacks else "Install it by hand"
        lines.append(("update_waits", f"commit {waits['commit']} {why}. {how}"))
    return lines + _last_request(installation)


def _last_request(installation):
    """What became of the last update that somebody asked for in Settings."""
    if not (found := offers.asked(installation)):
        return []
    at = found["accepted_at"]
    if found["state"] == "running":
        return [("last_request", f"{at}: {found['message']}" if nights.runs(installation) else f"{at}: was cut off, when {found['message']}")]
    return [("last_request", f"{at}: {found['message']}")]


def _last_night(installation, state, minute):
    moment = nights.wall()
    tonight, over = nights.night_at(moment, minute), nights.last_over(moment, minute)
    seen = state.get("night")
    if seen not in (tonight, over) or not seen:
        if nights.was_expected(installation, over, minute):
            return f"{over}: did not take place. The PC slept, or the app was not running"
        return "none yet"
    if state["state"] == "running" and not nights.runs(installation):
        return f"{seen}: was cut off, when {state['message']}{'. It goes on soon' if seen == tonight else ''}"
    if state["state"] == "later":
        ends = f"tried again at {state['next']}" if seen == tonight else "nothing was installed"
        return f"{seen}: {state['message']}, {ends}"
    return f"{seen}: {state['message']}"


def _version_of(installation, pair):
    """The number of the database version that this release has."""
    folder = installation.release(pair) / VERSIONS
    return max((int(path.stem) for path in folder.glob("*.json")), default=0)


def _state(installation, told, name, problem):
    found = told.get(name) or {}
    if not problem:
        return f"running since {found.get('since') or 'an unknown time'}"
    if installation.stopped():
        return "stopped"
    if not installation.kept_running():
        return "down: nothing keeps it running"
    return f"down: {found.get('reason') or problem}"
