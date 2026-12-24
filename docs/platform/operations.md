# Run the platform for a household

One script installs, updates, backs up and rolls back the platform on the household PC. It runs beside v1 and never touches it. For development, use the [development installation](install.md).

| You want to | Go to |
| --- | --- |
| Set it up | [First install](#first-install), [Start it with Windows](#start-it-with-windows), [Private address](#private-address), [Two accounts](#two-accounts) |
| Change the version | [Update](#update), [Roll back](#roll-back) |
| Repair something | [Read the status](#read-the-status), [Restore a backup](#restore-a-backup), [Reset a password](#reset-a-password) |
| Leave v1 | [Switch from v1](#switch-from-v1) |

The examples use these names. Set them in each new terminal:

```sh
FILE="$HOME/.config/stockpot/household.env"
HOUSEHOLD="$HOME/.local/share/stockpot-household"
CHECKOUT="$HOME/projects/dylan/recipe"
```

## Operator file

The only place that settings come from. `.env` files and exported variables change nothing. Lines are `NAME=value`, without quotes, and only you may read the file. Run `stop` and `start` after a change. After a change of `STOCKPOT_PORT` also run `address map --replace`. Run `address unmap` before you change `STOCKPOT_HTTPS_PORT`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `STOCKPOT_HOME` | None, required | The folder of the installation. On the Linux file system, outside of any checkout and apart from v1. Never change it later |
| `STOCKPOT_PORT` | `8010` | The port on this PC. v1 has `8000` |
| `STOCKPOT_PLATFORM_REGISTRATION_CODE` | None: registration is closed | Who has this code can create a household |
| `STOCKPOT_PLATFORM_INFERENCE_URL` | None: no local AI and no worker | The local queue |
| `STOCKPOT_PLATFORM_INFERENCE_MODEL_POLICY` | None | See [local AI](install.md#local-ai-checks-optional) |
| `STOCKPOT_PLATFORM_INFERENCE_VERIFICATION` | None | `disabled` turns local AI off |
| `STOCKPOT_PLATFORM_INFERENCE_IMAGES` | None | See [local AI](install.md#local-ai-checks-optional) |
| `STOCKPOT_BACKUP_TIME` | `03:30` | When the daily backup is due, in local time |
| `STOCKPOT_BACKUP_MAX_AGE_HOURS` | `26` | `status` reports a newest good backup that is older |
| `STOCKPOT_TAILSCALE` | `tailscale.exe` | The Tailscale program |
| `STOCKPOT_HTTPS_PORT` | `443` | The HTTPS port of the private address |

## Commands

`<script> <operator file> <command>`. For `install` the script is `deploy/platform.sh` of a checkout. After that use `$HOUSEHOLD/platform.sh`, which belongs to the release in use and needs no checkout.

| Command | Does |
| --- | --- |
| `install --checkout <folder> --commit <commit>` | Builds a release and creates an empty database |
| `run` | Keeps the app, worker and daily backup running. Windows starts this one |
| `status` | Shows what runs and whether it is well |
| `start` | Lets the app and worker run, and waits until the app answers |
| `stop` | Stops both until `start` or the next boot. `--all` also ends `run`. If WSL then shuts down, the Windows task starts it within five minutes, which counts as a boot |
| `update --checkout <folder> --commit <commit>` | Moves to that commit, or stays where it is |
| `rollback` | Goes back to the release before. `--leave-records` answers its question with yes |
| `backup` | Saves a checked copy now |
| `restore --archive <manifest>` | Uses the database of a backup. Needs `stop` first |
| `migrate` | Moves the database to the version of the release in use. Needs `stop` first. `update` and `restore` do this by themselves |
| `reset-password --username <name>` | Asks for a new password and signs that person out |
| `address show`, `address map`, `address unmap` | The private address. `map --replace` takes the port over from another program |

- Results are `name: value` lines on stdout. Progress and problems are on stderr.
- One command at a time. `status`, `backup` and `address` work at any time. While an update, rollback, restore or migration runs, nothing else starts the app.
- Nothing is ever deleted from `releases`, `data` and `archives`. The logs in `run` start over at 10 MB and keep one older file.

## Exit codes

| Exit | Meaning |
| --- | --- |
| 0 | Done. For `status`: all is well |
| 1 | It failed, and the release and database from before are in use. For `status`: something is down or stopped |
| 2 | An argument or a setting cannot be used, or a question was not answered with yes |
| 3 | In use: another command runs, `run` runs already, or `restore` and `migrate` need `stop` first |
| 4 | The database belongs to another version |
| 5 | `status` only: the app and worker run, but the newest good backup is too old |
| 6 | The change failed and so did the way back. See [Read the status](#read-the-status) |

## First install

1. Write the operator file. Set `STOCKPOT_HOME` to a folder that does not exist yet, and a registration code for now.

   ```sh
   mkdir -p "$(dirname "$FILE")"
   install -m 600 "$CHECKOUT/deploy/platform.env.example" "$FILE"
   nano "$FILE"
   ```

2. Install the commit that passed the [release checks](tickets/README.md). Name it instead of `origin/main` if main has moved on.

   ```sh
   git -C "$CHECKOUT" fetch origin
   "$CHECKOUT/deploy/platform.sh" "$FILE" install --checkout "$CHECKOUT" --commit origin/main
   ```

3. [Start it with Windows](#start-it-with-windows).
4. Make [two accounts](#two-accounts), then close registration.
5. Map the [private address](#private-address).

## Start it with Windows

A task of Windows starts `run` at boot, with nobody signed in. In PowerShell as administrator, from a copy of `deploy/windows`:

```powershell
$task = @{ Distro = "Ubuntu"; Installation = "/home/you/.local/share/stockpot-household"; OperatorFile = "/home/you/.config/stockpot/household.env" }
.\register-platform-task.ps1 @task -ShowCommand   # Only shows what it would run
.\register-platform-task.ps1 @task
.\register-platform-task.ps1 @task -Unregister    # Removes it again
```

- It starts within a minute. Check with `status`.
- If only Linux restarts, the task starts it again within five minutes.
- After the next restart of Windows, compare `linux_started` with the times of `app` and `worker` in `status`.
- If WSL does not start with nobody signed in, register again with `-LogonType Password`. It asks for your Windows password.

## Two accounts

1. Open `http://127.0.0.1:8010`. Register the first person with the registration code.
2. Under **Account**, make a join code. On the sign-in page the second person enters it as **Join code**. Both now share one household.
3. Close registration: delete the registration code from the operator file, then

   ```sh
   "$HOUSEHOLD/platform.sh" "$FILE" stop
   "$HOUSEHOLD/platform.sh" "$FILE" start
   "$HOUSEHOLD/platform.sh" "$FILE" status
   ```

   `status` shows `registration: closed`. The page no longer offers it. Join codes still work.

## Private address

Tailscale gives the devices of the household one HTTPS address. The app itself listens on this PC only.

```sh
"$HOUSEHOLD/platform.sh" "$FILE" address show
"$HOUSEHOLD/platform.sh" "$FILE" address map
"$HOUSEHOLD/platform.sh" "$FILE" address unmap
```

- These change `STOCKPOT_HTTPS_PORT` only. Other ports keep serving what they serve.
- `map` refuses while Tailscale Funnel is on, because that opens the PC to the internet.
- While v1 has port 443, `map` exits 2 and names it. Use another port, such as `8444`, to try the platform beside v1.
- Turn on **Run unattended** in Tailscale on Windows, so the address works with nobody signed in.

## Read the status

```sh
"$HOUSEHOLD/platform.sh" "$FILE" status
```

| Line | Meaning |
| --- | --- |
| `release`, `database`, `version` | The commit and file in use, and the version of its tables |
| `app`, `worker` | `running since` a time, `stopped`, or `down` with the reason |
| `linux_started` | When this Linux started |
| `keeper` | Whether `run` runs. Without it nothing starts the app |
| `registration`, `local_ai` | `open` or `closed`, `on` or `off` |
| `backup`, `backup_age_hours` | The newest good backup |
| `backup_problem`, `backup_failed`, `backup_damaged` | It is too old, the last try failed, or a newer one is damaged. A failed one is tried again after half an hour |
| `unconfirmed` | The last change has not been seen to work. The next start confirms it or goes back |
| `note` | Why the last change was undone, and which newer database file was kept |

- The logs are in `$HOUSEHOLD/run`: `keeper.log`, `app.log`, `worker.log` and `backup.log`.
- `another program has port` · End that program, or choose another `STOCKPOT_PORT`.
- After exit 6, read `status` and the logs, then run `stop` and `start`. If the app stays down, [restore a backup](#restore-a-backup).

## Update

```sh
git -C "$CHECKOUT" fetch origin
"$HOUSEHOLD/platform.sh" "$FILE" update --checkout "$CHECKOUT" --commit origin/main
```

1. It builds the release while the app keeps running.
2. It stops the app and worker, makes a backup, moves a copy of the database to the new version and tries the new release on that copy.
3. It switches, and confirms once the new release answers. Everyone stays signed in.

If a step fails, it goes back to the release and database from before, and exits 1. The app is away for less than a minute as a rule.

## Roll back

```sh
"$HOUSEHOLD/platform.sh" "$FILE" rollback
```

- **Same database version** · Keeps everything that was recorded, and asks nothing.
- **Earlier database version** · Goes back to the file from before the update. It lists what was recorded since, for each table, and goes on only after `yes`. The newer file stays, and `left_behind` names it.

Several rollbacks in a row go back further.

## Back up

A backup is made each day at `STOCKPOT_BACKUP_TIME`, and before each update and rollback. If the PC was off, it is made at the next start. Make one now with

```sh
"$HOUSEHOLD/platform.sh" "$FILE" backup
```

The backups are on the same disk as the data. A copy on another machine is not included.

## Restore a backup

```sh
ls "$HOUSEHOLD/archives"
"$HOUSEHOLD/platform.sh" "$FILE" stop
"$HOUSEHOLD/platform.sh" "$FILE" restore --archive "$HOUSEHOLD/archives/<name>.manifest.json"
"$HOUSEHOLD/platform.sh" "$FILE" start
```

- What was recorded after the backup is not in it. The database from before stays, and `kept` names it.
- Everyone signs in again, with the password of the day of the backup. Open join codes are cancelled.
- It works too when the database is damaged or missing.
- A backup of a later version exits 4. Update first.

## Reset a password

```sh
"$HOUSEHOLD/platform.sh" "$FILE" reset-password --username <name>
```

It asks for the new password. That person is signed out everywhere, and the app keeps running.

## Remove an installation

For a trial installation. This deletes its records.

1. Remove the Windows task as in [Start it with Windows](#start-it-with-windows). It would start the installation again.
2. Unmap the address and end everything.


   ```sh
   "$HOUSEHOLD/platform.sh" "$FILE" address unmap
   "$HOUSEHOLD/platform.sh" "$FILE" stop --all
   ```

3. Delete the folder `STOCKPOT_HOME` and the operator file.

## Switch from v1

Only after [R01D](tickets/R01D.md) passed and Dylan said go. v1 data is not moved. The platform starts empty.

1. Install the platform beside v1, as above, up to closing registration. `status` exits 0.
2. Set `STOCKPOT_HTTPS_PORT` to the port of v1, which is `443`. If you tried another port, run `address unmap` before you change it. Then look where the address leads.

   ```sh
   "$HOUSEHOLD/platform.sh" "$FILE" address show
   ```

   Go on only if it leads to v1, `http://127.0.0.1:8000`. It exits 1, because the address does not lead to the platform yet. This is the address that every device uses.

3. Back up v1 a last time, from the checkout that runs it.

   ```sh
   "$CHECKOUT/deploy/backup-run.sh"
   ```

4. In PowerShell as administrator, turn off the tasks of v1. Then stop v1. Its data and releases stay.

   ```powershell
   Disable-ScheduledTask -TaskName RecipeAppWslKeeper
   Disable-ScheduledTask -TaskName RecipeAppDailyBackup
   ```

   ```sh
   "$CHECKOUT/deploy/wsl-keeper.sh" stop
   ```

   This comes first, because the keeper of v1 can take the address back at any time.

5. Move the address. From here every device opens the platform.

   ```sh
   "$HOUSEHOLD/platform.sh" "$FILE" address map --replace
   ```

6. Open the address on a phone and sign in.

### Go back to v1

What was recorded in the platform stays there and does not come along.

1. In PowerShell as administrator, start v1 again.

   ```powershell
   Enable-ScheduledTask -TaskName RecipeAppDailyBackup
   Enable-ScheduledTask -TaskName RecipeAppWslKeeper
   Start-ScheduledTask -TaskName RecipeAppWslKeeper
   ```

2. Wait until v1 answers, then give it the address. This takes it from the platform.

   ```sh
   until curl -fsS http://127.0.0.1:8000/api/health; do sleep 2; done
   "$CHECKOUT/deploy/tailscale-serve.sh" apply
   "$CHECKOUT/deploy/tailscale-serve.sh" status
   ```

3. Open the address on a phone and check that v1 answers. The platform can keep running beside it.
