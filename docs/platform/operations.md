# Run the platform for a household

One script installs, updates, backs up and rolls back the platform on the household PC. It runs beside v1 and never touches it. For development, use the [development installation](install.md).

| You want to | Go to |
| --- | --- |
| Set it up | [First install](#first-install), [Start it with Windows](#start-it-with-windows), [Private address](#private-address), [Two accounts](#two-accounts) |
| Change the version | [Update](#update), [Roll back](#roll-back), [Update each night](#update-each-night) |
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
| `STOCKPOT_BACKUP_COPIES` | None: no copies | A folder on another disk that gets [a copy of each backup](#keep-the-backups-on-another-disk) |
| `STOCKPOT_NIGHTLY` | `off` | `on` [updates each night](#update-each-night) by itself |
| `STOCKPOT_NIGHTLY_TIME` | `04:00` | When the night begins, in local time. It lasts three hours |
| `STOCKPOT_NIGHTLY_PATH` | None | The folders of `uv` and of `node` and `npm`, with `:` between them. Windows starts `run` without them |
| `STOCKPOT_NIGHTLY_SOURCE` | `https://github.com/dylanmccoy/stockpot` | The public repository whose main is installed |

## Commands

`<script> <operator file> <command>`. For `install` the script is `deploy/platform.sh` of a checkout. After that use `$HOUSEHOLD/platform.sh`, which belongs to the release in use and needs no checkout.

| Command | Does |
| --- | --- |
| `install --checkout <folder> --commit <commit>` | Builds a release and creates an empty database |
| `run` | Keeps the app, worker and daily backup running, and starts the [copies and nights](#update-each-night) that are set. Windows starts this one |
| `status` | Shows what runs and whether it is well |
| `start` | Lets the app and worker run, and waits until the app answers |
| `stop` | Stops both until `start` or the next boot. `--all` also ends `run` and a night. If WSL then shuts down, the Windows task starts it within five minutes, which counts as a boot |
| `update --checkout <folder> --commit <commit>` | Moves to that commit, or stays where it is |
| `rollback` | Goes back to the release before. `--leave-records` answers its question with yes |
| `backup` | Saves a checked copy now |
| `restore --archive <manifest>` | Uses the database of a backup. Needs `stop` first |
| `migrate` | Moves the database to the version of the release in use. Needs `stop` first. `update` and `restore` do this by themselves |
| `reset-password --username <name>` | Asks for a new password and signs that person out |
| `address show`, `address map`, `address unmap` | The private address. `map --replace` takes the port over from another program |

- Results are `name: value` lines on stdout. Progress and problems are on stderr.
- One command at a time. `status`, `backup` and `address` work at any time. While an update, rollback, restore or migration runs, nothing else starts the app.
- Nothing finished is ever deleted from `releases`, `data` and `archives`. A build that fails or is stopped leaves nothing. If the command itself was killed, the next `start`, `stop`, `update`, `rollback`, `restore` or `migrate` removes what is left.
- The logs in `run` start over at 10 MB and keep one older file.

## Exit codes

| Exit | Meaning |
| --- | --- |
| 0 | Done. For `status`: all is well |
| 1 | It failed, and the release and database from before are in use. For `status`: something is down or stopped |
| 2 | An argument or a setting cannot be used, or a question was not answered with yes |
| 3 | In use: another command runs, `run` runs already, or `restore` and `migrate` need `stop` first |
| 4 | The database belongs to another version |
| 5 | `status` only: the app and worker run, but the newest good backup is too old |
| 6 | The change failed and so did the way back, or a full disk left the change unconfirmed. See [Read the status](#read-the-status) |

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
2. Under **Settings**, make a join code. On the sign-in page the second person enters it as **Join code**. Both now share one household.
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
- On a full disk the app stays up and shows what is saved, but saves fail. Logs stop, and `status` can show an old state. Free some room, and the rest goes on by itself.
- `another program has port` · End that program, or choose another `STOCKPOT_PORT`.
- After exit 6, read `status` and the logs, then run `stop` and `start`. If the app stays down, [restore a backup](#restore-a-backup).

## Update

```sh
git -C "$CHECKOUT" fetch origin
"$HOUSEHOLD/platform.sh" "$FILE" update --checkout "$CHECKOUT" --commit origin/main
```

1. It builds the release while the app keeps running.
2. It lets a backup that is running finish, for up to 30 minutes. Then it stops the app and worker, makes a backup, moves a copy of the database to the new version and tries the new release on that copy. An app that crashes during the wait comes back when the command ends.
3. It switches, and confirms once the new release answers. Everyone stays signed in.

If a step fails, it goes back to the release and database from before, and exits 1. The app is away for less than a minute as a rule.

## Roll back

```sh
"$HOUSEHOLD/platform.sh" "$FILE" rollback
```

- **Same database version** · Keeps everything that was recorded, and asks nothing.
- **Earlier database version** · Goes back to the file from before the update. It lists what was recorded since, for each table, and goes on only after `yes`. The newer file stays, and `left_behind` names it.

A rollback to a release with the same database version first lets a running backup finish, as an update does. Several rollbacks in a row go back further.

## Update each night

Off until you turn it on. Then the household has a green commit of main the next morning, and nobody runs a command. The PC has to be on and awake for it. If it sleeps, `status` says that the night did not take place.

> **Whoever can push to main can run any program as Dylan’s Linux user on this PC within a day, and read and change every record and backup.** That includes anyone who gets into the GitHub account, or an agent that merges. The tests and checks do not stop somebody who means harm. Main has no protection today.

**Once, before you turn it on**

1. [Update](#update) by hand to a release that has this section.
2. Install WebKit and the system libraries that it needs. This asks for the root password.

   ```sh
   cd "$CHECKOUT/frontend" && npm ci && npx playwright install --with-deps webkit
   ```

3. Check that its tests pass with as little around them as at night. It takes about 8 minutes.

   ```sh
   env -i HOME="$HOME" PATH="$PATH" GST_PLUGIN_PATH_1_0=/usr/lib/x86_64-linux-gnu/gstreamer-1.0 npm run test:e2e:webkit
   ```

4. Choose [the second folder](#keep-the-backups-on-another-disk) and make it.
5. Find the folders of the tools: `dirname "$(command -v uv)" "$(command -v node)"`.

**Turn it on** · Add these lines to the operator file. They count at once, without `stop` and `start`.

```sh
STOCKPOT_BACKUP_COPIES=<the second folder>
STOCKPOT_NIGHTLY_PATH=<the folder of uv>:<the folder of node>
STOCKPOT_NIGHTLY=on
```

**Turn it off** · Set `STOCKPOT_NIGHTLY=off`. A night that runs then stops before it touches the app. If it has stopped the app already, it finishes within a minute.

**Before a rollback to a release without this section**, take out every line that starts with `STOCKPOT_NIGHTLY` or `STOCKPOT_BACKUP_COPIES`. An older release refuses an operator file with settings that it does not know.

**What a night does**

1. It asks GitHub, without a login, for the newest commit of main whose checks passed and whose code CI tested.
2. It waits while somebody cooks, the app is down or stopped, or the newest copy of a backup is too old. It looks again every 30 minutes.
3. It runs the tests in WebKit on a checkout of its own, `$HOUSEHOLD/nightly`.
4. It updates as [`update`](#update) does. The old and the new release also read one copy of the database, before and after the switch. If they read something else, the old release comes back.

| Compared | Not compared |
| --- | --- |
| Recipes: title, tags, revision, archived or not | What is in a recipe, such as its ingredients and steps |
| What is in stock | The history of the stock |
| What is still on the shopping list | What was bought |
| Planned meals | Saved meals |
| Cooks that run, with their timers | Finished cooks |

A fault in the right column shows only when somebody uses the app. Then use [`rollback`](#roll-back). A backup is made before each update.

**What stays with you**

- An update that changes the version of the database. `update_waits` names it. Its tests in WebKit have not run, so run them first, then install it by hand.
- A commit that failed is never tried again, nor is one that `rollback` left. The next one with other code is. To install it all the same, use `update`. Going on from it by hand also takes back that a `rollback` left it.
- After a `rollback`, the next night still installs a newer commit. To stay on the old release, turn nights off.
- After an update of Playwright, or of Node with `nvm`, repeat steps 2 and 5. `last_night` names what is missing.
- Old releases stay on the disk, one more for each night with news. Below 5 GB of free room nothing is built.

**What `status` adds**

| Line | Meaning |
| --- | --- |
| `nightly` | It is on, and when the night begins |
| `nightly_problem` | Why no night can install anything |
| `last_night` | The day it began and how it ended, or what it does now |
| `update_waits` | The commit that waits for you |
| `copies` | The second folder and its newest good copy |
| `copies_problem` | It is missing, full or read-only, or does not answer |
| `copies_note` | It is on the same file system as the installation |

These lines never change the exit code. The logs are `night.log`, `night-tests.log` and `copies.log` in `$HOUSEHOLD/run`.

### Keep the backups on another disk

Set `STOCKPOT_BACKUP_COPIES` to a folder that exists. Each backup is copied there and read back, also with nights off.

- **Which folder fits** · One on a second drive or a USB drive of the PC, such as `/mnt/d/stockpot-backups`. `/mnt/c` is as a rule the same disk, because Linux is stored there. `status` cannot see that, so check it in the Disk Management of Windows.
- **Who can read it** · On a Windows drive, everybody who uses this PC. The copies hold every record of the household.
- Nothing ever makes that folder, because a drive that is away would look like an empty one. Nothing in it is deleted either.
- To restore from it, give `restore` the manifest there: `--archive <the second folder>/<name>.manifest.json`.

## Back up

A backup is made each day at `STOCKPOT_BACKUP_TIME`, and before each update and rollback. If the PC was off, it is made at the next start. Make one now with

```sh
"$HOUSEHOLD/platform.sh" "$FILE" backup
```

The backups are on the same disk as the data, unless you [name a second folder](#keep-the-backups-on-another-disk).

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
- **With local AI** · `start` sends every request that still waited in the backup, even if the queue got it since. To check first, put `STOCKPOT_PLATFORM_INFERENCE_VERIFICATION=disabled` in the operator file before `start`. Then [compare the requests](install.md#compare-the-ai-requests-of-a-backup), take the line out, and run `stop` and `start`.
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

Only after [R01D](tickets/R01D.md) passed and Dylan said go. An agent does all of it. v1 data is not moved. The platform starts empty.

**Needs Dylan in person** · Running PowerShell as administrator, choosing the account passwords, opening the address on a phone and signing in there, and a time to restart Windows. Only if the task needs `-LogonType Password`, also the Windows password.

**Checks that only the switch can make** · [H03](tickets/H03.md) left these three open as [H03-G1](followups.md#bugs-and-gaps). Do each at its step, record the result there, and close the row when all passed. Until then v1 stays installed, and [H04](tickets/H04.md) waits. Nobody rehearses the way back to v1, because Dylan needs none (2026-12-27).

| Check | When | Pass |
| --- | --- | --- |
| [Real address](#check-the-real-address) | Before v1 stops | The phone opens the platform on a spare port, and v1 keeps its address |
| [Windows task](#check-the-windows-task) | Before v1 stops | The task runs the platform |
| [Nobody signed in](#check-a-start-with-nobody-signed-in) | Before v1 stops | After a restart of Windows, the platform ran before anyone signed in |

If a check fails and its section does not help, stop there. The household keeps using v1. Tell Dylan and open a ticket.

1. Install the platform beside v1, as above, up to closing registration, but leave port 443 to v1. `status` exits 0. Then make the first three checks.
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

6. Open the address on a phone and sign in. If it does not open, go back to v1 at once.

### Check the real address

1. Set `STOCKPOT_HTTPS_PORT=8444` in the operator file. Then

   ```sh
   tailscale.exe serve status
   "$HOUSEHOLD/platform.sh" "$FILE" address map
   tailscale.exe serve status
   ```

   **Expect** · `address map` exits 0 and shows `https://<this PC>:8444/ leads to http://127.0.0.1:8010`. The second list has that line more, and every other line is unchanged.
2. Open `https://<this PC>:8444` on a phone that is in Tailscale, and sign in. Then open the usual address.
   **Expect** · The first shows the platform and the second still shows v1.
3. Take it away again.

   ```sh
   "$HOUSEHOLD/platform.sh" "$FILE" address unmap
   tailscale.exe serve status
   ```

   **Expect** · Exit 0, `address: none`, and the list from the start.

| If | Do |
| --- | --- |
| `map` exits 1 and names Funnel | Ask Dylan what uses it. Nothing was changed |
| `map` exits 2 | Another program has 8444. Choose another port |
| The phone does not open it, but `status` exits 0 | Check that the phone is connected to Tailscale, and that its access rules allow port 8444 |
| Another line changed | Put it back with `tailscale.exe serve --bg --https=<port> <target>`, as in the first list. Never use `serve reset` |

### Check the Windows task

1. End the installation, so that only the task can start it.

   ```sh
   "$HOUSEHOLD/platform.sh" "$FILE" stop --all
   "$HOUSEHOLD/platform.sh" "$FILE" start
   ```

   **Expect** · `start` exits 1, because nothing runs that starts the app.
2. Register the task as in [Start it with Windows](#start-it-with-windows), and start it. Don't start `run` by hand, or `status` passes without the task.

   ```powershell
   Start-ScheduledTask -TaskName StockpotPlatform
   ```

   Wait a minute, then look.

   ```sh
   "$HOUSEHOLD/platform.sh" "$FILE" status
   ```

   **Expect** · Exit 0, `keeper: running`, and `app` running since just now. No window is open.

| If | Do |
| --- | --- |
| Registering says that access is denied | Use PowerShell as administrator |
| `keeper: not running` | Run `(Get-ScheduledTaskInfo StockpotPlatform).LastTaskResult` in PowerShell, and the command that `-ShowCommand` prints. The second one shows the error |
| It runs by hand but not from the task | Register again with `-LogonType Password` |

### Check a start with nobody signed in

1. Use the next restart of Windows, or ask Dylan for a time. v1 goes down with it and comes back by its own task. Leave the PC at the sign-in screen for ten minutes.
2. After signing in, compare the times.

   ```powershell
   $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
   Get-WinEvent -FilterHashtable @{ LogName = "System"; ProviderName = "Microsoft-Windows-Winlogon"; Id = 7001; StartTime = $boot } |
     Sort-Object TimeCreated | Select-Object -First 1 TimeCreated
   ```

   ```sh
   "$HOUSEHOLD/platform.sh" "$FILE" status
   ```

   **Expect** · Exit 0. `linux_started`, `app` and `worker` are all earlier than that first sign-in.

| If | Do |
| --- | --- |
| They are later than the sign-in | Register the task again with `-LogonType Password`, and repeat the check |
| `linux_started` is earlier, but `app` is down | Read `keeper.log` and `app.log` |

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
