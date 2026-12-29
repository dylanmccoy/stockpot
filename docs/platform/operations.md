# Run the platform for a household

One script installs, updates, backs up and rolls back the platform on the household PC. For development, use the [development installation](install.md).

| You want to | Go to |
| --- | --- |
| Set it up | [First install](#first-install), [Start it with Windows](#start-it-with-windows), [Private address](#private-address), [Two accounts](#two-accounts) |
| Change the version | [Update](#update), [Roll back](#roll-back), [Update each night](#update-each-night) |
| Repair something | [Read the status](#read-the-status), [Restore a backup](#restore-a-backup), [Reset a password](#reset-a-password) |
| Prepare the PC and the phones | [Keep the PC awake](#keep-the-pc-awake), [Phones](#phones) |
| Find or start v1, the first app | [Switch from v1](#switch-from-v1) |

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
| `STOCKPOT_HOME` | None, required | The folder of the installation. On the Linux file system, outside of any checkout and apart from the folders of v1. Never change it later |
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
- If `keeper` does not run, `(Get-ScheduledTaskInfo StockpotPlatform).LastTaskResult` has the exit code, and the command that `-ShowCommand` prints shows the error.
- If Windows does not open `http://127.0.0.1:8010` while `status` exits 0, set `localhostForwarding=true` under `[wsl2]` in `%UserProfile%\.wslconfig`, and run `wsl --shutdown`.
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
- While another program has the port, `map` exits 2 and names it. Use another port, such as `8444`, or take it over with `map --replace`.
- Turn on **Run unattended** in Tailscale on Windows, so the address works with nobody signed in.
- Every device in the tailnet can reach the address. To allow only some, write a rule for this PC in the [access controls](https://login.tailscale.com/admin/acls) of Tailscale. Everyone still signs in to the app.
- Never use `tailscale funnel` or a port forward of the router. Both open the PC to the internet.

## Keep the PC awake

A PC that sleeps serves nobody. In PowerShell:

```powershell
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
```

On a laptop, also set what closing the lid does to **Do nothing** while it is plugged in.

## Phones

1. Invite the person to the tailnet, in Tailscale under **Users**.
2. On the phone, install Tailscale, sign in, allow the VPN and turn it on. **Connect on demand** (iPhone) or **Always-on VPN** (Android) keeps it on.
3. Open the address that `address show` prints, in Safari or Chrome. There is no certificate warning. Add it to the Home Screen.
4. Sign in with the person's own account.

| If | Do |
| --- | --- |
| The address is not found | Turn Tailscale on. Check that the access rules cover this phone |
| A certificate warning | Compare the address with `address show`. Never go past the warning |
| It opens, but signing in fails | It is the account and not the network. [Reset the password](#reset-a-password) |

The app needs a connection. It does not work offline.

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

Off until you turn it on. Then the household has a green commit of main the next morning, and nobody runs a command. The PC has to be on and [awake](#keep-the-pc-awake) for it. If it sleeps, `status` says that the night did not take place.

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

**Turn it off** · Set `STOCKPOT_NIGHTLY=off`. A night that runs then stops before it touches the app. If it has stopped the app already, it finishes, as a rule within a minute.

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

- An update that changes the version of the database. `update_waits` names it. [Settings](#install-an-update-from-settings) can install it, with the checks of a night. By hand nothing runs its tests in WebKit, so run them first.
- A commit that failed is never tried again, nor is one that `rollback` left. The next one with other code is. To install it all the same, use `update`. Any `update` from it by hand, also to an older one, takes back that a `rollback` left it.
- After a `rollback`, the next night still installs a newer commit. To stay on the old release, turn nights off.
- After an update of Playwright, or of Node with `nvm`, repeat steps 2 and 5. `nightly_problem` names what is missing.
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

## Install an update from Settings

Settings says when the app was updated and what is new. With nights on, or with `look`, it also has a button for an update that waits.

> **A press by anyone who is signed in, in any household of this PC, runs what is on main as Dylan’s Linux user.** It passes the checks of a night first. Those do not stop somebody who means harm, as [above](#update-each-night).

| `STOCKPOT_NIGHTLY` | At night | In Settings |
| --- | --- | --- |
| `on` | Installs what it can | The button only for a change of the database version |
| `look` | Looks once, and installs nothing | The button for each newer green commit |
| `off`, or no line | Nothing | No button |

**With `look` nothing is ever installed until somebody presses the button.** To turn it on:

1. Do the steps [before you turn nights on](#update-each-night). They are the same, because a press makes the checks of a night.
2. Add these lines to the operator file. They count at once, without `stop` and `start`.

   ```sh
   STOCKPOT_BACKUP_COPIES=<the second folder>
   STOCKPOT_NIGHTLY_PATH=<the folder of uv>:<the folder of node>
   STOCKPOT_NIGHTLY=look
   ```

3. The app looks once a night, from 04:00 or `STOCKPOT_NIGHTLY_TIME` on, for up to three hours. The PC has to be [awake](#keep-the-pc-awake) then. For a first look right away, set the time to a few minutes ago and later take that line out.
4. Check `status`: `nightly` says that it only looks, and `last_night` how the look ended.

- Without the second folder or a tool, Settings says that an update is ready and that the PC has to be set up first. `nightly_problem` names what is missing.
- To turn it off, set `STOCKPOT_NIGHTLY=off`. The button goes, and a press that still runs its checks ends before it touches the app.

**What a press does**

1. It asks. The question says what going back would lose, and names who cooks.
2. It checks for about 10 minutes, as a night does: the tests in WebKit, the room, a copy of a backup, and one copy of the database read by both releases.
3. It installs exactly the commit that waited at the press. The app is away for about a minute.
4. After a change of the database version, the app saves nothing until the new release is confirmed. Pages wait and send again by themselves.

It does not switch if a new cook begins meanwhile, two hours have passed, you set `off`, or you change the release by hand. Nothing is tried again by itself. A commit that failed is not offered again.

**Before a rollback to a release from before this section**, change `STOCKPOT_NIGHTLY=look` to `off`. Such a release refuses `look`, and its app does not start.

**What `status` adds**

- `nightly` says that the app only looks.
- `last_request` says when somebody last asked in Settings, how that ended and why.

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

v1 was the first app of the household. Dylan switched to the platform on 2026-12-28, with an empty database. The [guide of that day](https://github.com/dylanmccoy/stockpot/blob/v1-last/docs/platform/operations.md#switch-from-v1) has the steps. One of its checks is left, [H03-G1](followups.md#bugs-and-gaps): [a start with nobody signed in](#check-a-start-with-nobody-signed-in).

The code of v1 is no longer on main. The tag `v1-last` has all of it, with its specs and plans: `git show v1-last:<path>`. Its [README](https://github.com/dylanmccoy/stockpot/blob/v1-last/README.md#operating-the-server) says how to run v1, and how to restore one of its backups.

### Where v1 is

The data of v1 and its last release are still on the household PC. Its older releases and its queue for local AI were deleted on 2026-12-28, as Dylan chose, so v1 has no local AI if it comes back. Nothing of the platform reads, changes or deletes it, and Git ignores what is in the checkout.

| What | Where |
| --- | --- |
| Database | `~/.local/share/recipe-app/recipe.db` |
| Backups | `~/.local/share/recipe-app/backups` |
| Copies from before a restore, older pages, logs | `pre-restore`, `builds` and `run` in the same folder |
| Last release | `~/.local/share/stockpot-releases`, in the folder of its commit `68621b4c` |
| Settings, in the checkout | `deploy/deploy.env`, with older copies beside it, `backend/.env` and `frontend/.env` |
| Built page, in the checkout | `frontend/dist` |
| Development database, in the checkout | `backend/recipe.db`. By default the first install of v1 copied it, so it can hold early records of the household |
| Windows tasks | `RecipeAppWslKeeper` and `RecipeAppDailyBackup`, both turned off |

### Check a start with nobody signed in

1. Use the next restart of Windows, or ask Dylan for a time. Leave the PC at the sign-in screen for ten minutes.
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

What was recorded in the platform stays there and does not come along. Nobody has tried this on the household PC, because Dylan needs no way back (2026-12-27).

1. Get the scripts of v1. The Windows tasks and `deploy/deploy.env` need them in the checkout itself, so a second folder does not do.

   ```sh
   git -C "$CHECKOUT" fetch origin tag v1-last
   git -C "$CHECKOUT" switch --detach v1-last
   (cd "$CHECKOUT/backend" && uv sync --frozen)
   ```

   Leave the checkout there while v1 runs. Work on the platform in another worktree.
2. In PowerShell as administrator, start v1 again.

   ```powershell
   Enable-ScheduledTask -TaskName RecipeAppDailyBackup
   Enable-ScheduledTask -TaskName RecipeAppWslKeeper
   Start-ScheduledTask -TaskName RecipeAppWslKeeper
   ```

3. Wait until v1 answers, then give it the address. This takes it from the platform.

   ```sh
   until curl -fsS http://127.0.0.1:8000/api/health; do sleep 2; done
   "$CHECKOUT/deploy/tailscale-serve.sh" apply
   "$CHECKOUT/deploy/tailscale-serve.sh" status
   ```

4. Open the address on a phone and check that v1 answers. The platform can keep running beside it.

To leave v1 again, first turn its tasks off in PowerShell as administrator, or its keeper takes the address back.

```powershell
Disable-ScheduledTask -TaskName RecipeAppWslKeeper
Disable-ScheduledTask -TaskName RecipeAppDailyBackup
```

Then stop v1 while its scripts are still there, give the address to the platform, and put the checkout back.

```sh
"$CHECKOUT/deploy/wsl-keeper.sh" stop
"$HOUSEHOLD/platform.sh" "$FILE" address map --replace
git -C "$CHECKOUT" switch main
(cd "$CHECKOUT/backend" && uv sync --frozen)
```
