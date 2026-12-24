# Installing the co-op mod

Two people, two copies of Starsector, one shared campaign. Both of you do everything on this page.
There is no "client-only" install; the two machines run the same mod and check each other at
connect time.

## Quick start

1. Unzip so `mod_info.json` sits in `<Starsector>\mods\coop`.
2. Double-click `<Starsector>\mods\coop\Coop Launcher.cmd`.
3. Open **Details** beside the installation status and press **Fix** on each repairable problem.
   That is the classpath entry in `vmparams` and
   the mod tick in `enabled_mods.json`, the two things the mod cannot do for itself once the game is
   running.
4. Host: press **Host a game**, leave **Campaign** on `New campaign`, press **Copy invite**, and
   send that line to your partner.
5. Guest: press **Join a game**, then **Paste invite**. Address, port, password, seed,
   sector size and star age all come out of the line.
6. Both press **Launch Starsector**, then **Play** in the vanilla launcher window that follows.
7. Both start a New Game, or load the save named on the line under the card, whichever that line
   says.

Everything below is the same thing at length, plus what to do when a step does not go through.

---

## 1. What has to match on both PCs

| Thing | Requirement |
|---|---|
| Starsector version | `0.98.5a-RC10` on both. Other versions are refused for co-op. |
| The co-op mod | The same packaged download, unzipped on both. Different build identities are refused even when the version number matches. |
| Mod folder name | Exactly `coop`, so the path reads `<Starsector>\mods\coop` on both. |
| Every other mod | Same list, same versions, on both. |
| Ironman | Off on both. A session where either side is in Ironman mode is refused. |
| Campaign mode | Normal on both. Co-op new games use Normal mode automatically. Loading a Survival save blocks the co-op connection. |

Section 8 explains what the refusal message looks like and how the check works.

## 2. Unpack the mod

Download `coop-0.2.2.zip` from the [0.2.2 preview release](https://github.com/AyoKeito/starsector-coop/releases).
Both players need this packaged ZIP, which contains the launcher, game jars and data. Install it
manually. The launcher's update check follows stable releases.

Unzip so that `mod_info.json` sits directly in `<Starsector>\mods\coop`:

```text
K:\Starsector\mods\coop\mod_info.json
K:\Starsector\mods\coop\jars\coop.jar
K:\Starsector\mods\coop\jars\coop-forks.jar
K:\Starsector\mods\coop\jars\coop-launcher.jar
K:\Starsector\mods\coop\jars\flatlaf.jar
K:\Starsector\mods\coop\Coop Launcher.cmd
K:\Starsector\mods\coop\data\
```

If your unzip produced `mods\coop\coop\mod_info.json`, move the inner folder up one level. If it
produced `mods\starsector-coop-1.0\`, rename it to `coop`. The folder name travels over the wire as
part of the install comparison, so `coop-v1` on one PC and `coop` on the other will not connect.

## 3. Put `coop-forks.jar` on the classpath

**Press Fix in the launcher and it is done.** Start `Coop Launcher.cmd` (section 5). Installation details
shows a red row reading `coop-forks.jar first on the JVM classpath`, with a **Fix** button on it. The
button copies `<Starsector>\vmparams` to `vmparams.backup`, then puts one 33-character entry at the
front of the classpath. Nothing else on the line changes, the file stays one line, and no newline is
added to the end of it. If a `vmparams.backup` is already sitting there it is left alone, so the copy
you took before your first edit is the one that survives.

A Starsector update overwrites `vmparams` and the row goes red again. Press **Fix** again; there is
nothing else to redo.

Why the file has to be touched at all: `jars/coop.jar` loads the way every mod's jar loads, from
`mod_info.json`. `jars/coop-forks.jar` cannot. It holds modified engine classes, including native
NPC managers and the ambient-world hooks, and the JVM only prefers
a copy over the original if the copy comes earlier on the system classpath. Starsector's mod loader is
a child classloader, which is too late. So the jar has to be named in `vmparams`, the file holding
the JVM command line the game starts with.

This release requires those hooks. Correct a missing or misplaced classpath entry before launching;
stock engine classes do not provide the co-op NPC and ambient-world behavior.

### When Fix cannot do it

Two cases send you to the manual edit. On an install under `Program Files`, Windows refuses the write
to an ordinary process: the launcher asks whether to restart itself as administrator, and if you
approve the Windows prompt a second launcher window opens and makes the edit. Refuse the prompt and
nothing is written. On a modded-JRE install the game starts from a `.bat` file carrying its own
`-classpath` and `vmparams` is never read at all, so the launcher refuses to touch it and prints these
instructions instead.

**Back up the file first.** Copy `<Starsector>\vmparams` to `vmparams.backup`.

Open `<Starsector>\vmparams` in a text editor. It has no extension and holds one very long line.
Find the text ` -classpath ` and insert this immediately after it, semicolon included:

```text
..\mods\coop\jars\coop-forks.jar;
```

The classpath on a stock 0.98.5a-RC10 Windows install starts like this:

```text
 -classpath janino.jar;commons-compiler.jar;commons-compiler-jdk.jar;starfarer.api.jar;...
```

After the edit:

```text
 -classpath ..\mods\coop\jars\coop-forks.jar;janino.jar;commons-compiler.jar;commons-compiler-jdk.jar;starfarer.api.jar;...
```

Rules for the edit:

- The relative path is correct as written. The launcher runs the JVM from `starsector-core`, so `..`
  is the install root.
- It must be first in the list. Behind `starfarer.api.jar` it does nothing.
- Save as plain text. Do not let the editor turn the single line into several, and do not change
  anything else on it. A `vmparams` that arrives split over several lines is one the launcher's Fix
  button will refuse, because it cannot tell which line the JVM reads.
- Redo the edit after any Starsector update; the installer overwrites `vmparams`.
- On a modded JRE setup where the launcher is a `.bat` file instead, put the same entry at the front
  of that file's `-classpath`.

## 4. Enable the mod

The co-op launcher's `co-op enabled in mods\enabled_mods.json` row carries the same **Fix** button,
which adds `"coop"` to `<Starsector>\mods\enabled_mods.json` and leaves every other mod in the list
where it was. It writes the file the vanilla launcher would have written, so ticking and unticking
mods afterwards works as normal.

By hand instead: start Starsector's own launcher (`starsector.exe`), click MODS, tick **Starsector
Coop V1**, click OK. Both players. If either of you has other mods ticked, the other must tick the
identical set.

## 5. The launcher

Double-click `Coop Launcher.cmd` in `<Starsector>\mods\coop`. It runs on the JRE that ships with the
game, in `<Starsector>\jre`, so there is nothing to install and no Java to set up. Windows only in
this release.

The first time you run it after a download, Windows may put up an "Open File - Security Warning" box
for the `.cmd`. Press Run. That prompt comes from the download flag Windows puts on the file, and it
appears once.

The launcher works out where the game is from its own location, so leave `Coop Launcher.cmd` in
`<Starsector>\mods\coop`; a shortcut to it is fine, a copy on the desktop is not. If it guesses
wrong anyway, open the footer's **Details** and use **Folder** to select the installation.

What it does: it writes your settings into `saves\common\coop_options.json.data`, tells you about
anything wrong with the install, and starts `starsector.exe`. It does not replace the vanilla
launcher; that window still comes up and you still press Play in it. The only files it edits outside
`saves\common` are `vmparams` and `mods\enabled_mods.json`, and only when you press **Fix** on the row
that names one of them. Every other red row is reported with the fix and left to you.

### Hosting a game

1. Press **Host a game** and choose **Campaign**. Leave it on `New campaign` for a fresh sector,
   or pick a saved campaign to continue. The advice below the invite names the save to load.
2. **Customize** opens the new campaign's seed, sector size and star age. A seed is generated for
   you; **Generate seed** replaces it. Saved campaigns show **Details** instead, with their world
   settings read-only and the full save advice.
3. The **Edit connection** pencil beside **Copy invite** opens your address, port, password and full invite. Leave the port at 7777
   unless another program uses it. The address is looked up automatically; use **Look up** to retry,
   or enter the address you use over a LAN or VPN.
4. The password is generated and included in the invite. The reveal button shows it; deliberately
   clearing it creates an open session and stops the launcher generating another one.
5. Press **Copy invite** and send the line to your partner. **Copied** confirms the clipboard write.
   Changing the campaign or connection reminds you to copy a fresh invite.

Settings windows have a **Done** button and close with Escape. Edits stay in the launcher and are
written to the options file when you press **Launch Starsector**. Opening details does not resize
the setup screen or move its Launch button.

The invite looks like this, and it carries the password in clear text, so send it the way you would
send a password:

```text
coop://203.0.113.9:7777/?seed=MN-1234567890123456789&pw=hullmod&size=normal&age=mixed
```

Picking an existing campaign adds one more part on the end, `cid`, which is that campaign's id. It is
what lets your partner's launcher name the save they should load. An invite for a new campaign does
not carry it.

### The line that says which save to load

The launcher cannot load or edit a campaign save for you. It reads the co-op save index and
names the right one, under the card, in a single line:

```text
Load the save "Kaz Alba", level 12, saved 2026-05-28 18:16 (folder save_Kaz_1402953574686505955).
```

Start the game, press **Load Game**, and pick the slot that matches. The folder name in brackets is
there for the case the load screen shows you two saves that look alike; it is the folder under
`<install>\saves`.

The other two things it can say are just as literal. `Start a New Game with the seed above` means
this session is a fresh campaign, so neither of you loads anything. `No co-op save for this campaign
on this machine: start a New Game with the seed above` means the campaign your partner picked has
never been saved on your PC, which is what a first session looks like from the guest's side.

In **New Game**, hover over the co-op **Continue** button to see the seed used for world generation.
Starsector's **Domain sector registry ID** field can show a different ID.

If the launcher cannot read `saves\common\coop_saves.json.data`, or that file was written by a newer
version of the mod than the launcher, it says so on that same line and stops naming saves. Nothing
else changes and **Launch Starsector** still works.

The mod checks the same thing from inside the game. Load a save that is not the campaign the
launcher was pointed at and a message names the save you meant to load instead. A save that has
never been in a co-op session counts as the wrong one too, and the message says so. It is a warning,
not a refusal: it appears, you close it, and the game carries on. Loading an unrelated save on
purpose is allowed.

### Joining a game

Press **Join a game**, then **Paste invite**, or paste the host's `coop://` line into the invite
field. An accepted invite fills the connection and campaign settings and shows a readable session
summary. The save advice tells you whether to start a New Game or load a matching save.

An invalid invite shows an explanation beside the field and blocks launching with that invite.
Clear the invite to use a manual connection instead. The **Edit connection** pencil on the session card exposes the host address,
port, password and seed. Sector size and star age come from the invite and remain read-only;
invitations without those values use `normal` and `mixed`.

### Check connection

Both roles use **Check connection**. The host checks first and leaves the launcher open; the guest
then checks with the invite pasted in. The main screen shows progress and the next action in a
reserved status area. Click the circular status icon to open **Connection details**, including TCP and UDP pass/fail labels,
the responding launcher version and the round trip in milliseconds.

The host keeps the temporary router mapping open while the guest checks the connection. It is
released before launching. Changing the role or endpoint discards the old result.
**Launch Starsector** waits for an active check or mapping cleanup to finish.
`CONNECT.md` explains the results and how to fix a failed connection.

### The install check

The footer shows **Install ready**, or the number of problems and warnings. Its **Details** button
opens the installation window, initially showing only checks that need attention. **Show all
checks** reveals passed checks. **Refresh** rechecks the installation, **Guide** opens this file,
and **Folder** selects a different Starsector folder. **Fix** applies a supported repair and
rechecks automatically; its result is recorded in **Logs**.

| Row | Fails when |
|---|---|
| `Starsector install` | The folder the launcher is looking at has no `starsector.exe`, `vmparams` and `starsector-core` in it. |
| `starsector.exe` | The executable is not next to the `mods` folder. |
| `jre\bin\javaw.exe` | The install has no bundled JRE. A modded-JRE install starts the game from a `.bat` instead; launch it that way and use this window for settings only. |
| `starsector-core` | The folder is missing. |
| `mods\coop\jars\coop.jar` | The mod is unpacked wrong or incompletely. |
| `mods\coop\jars\coop-forks.jar` | Same. |
| `coop-forks.jar first on the JVM classpath` | Section 3 was skipped, or the entry is on the line but behind another jar, where it does nothing. Any way of writing the path counts (relative or absolute, either slash, any capitalisation); only its position on the line matters. **Fix** makes the edit, moving an entry that is in the wrong place rather than adding a second copy. |
| `no leftover -Dcoop.* in vmparams` | See below. No **Fix** button: these are flags somebody put there deliberately, and the launcher does not delete them. |
| `co-op enabled in mods\enabled_mods.json` | The mod is not ticked. **Fix** ticks it. |
| `mod_info.json version matches coop.jar` | Two builds got mixed in one folder. Delete `mods\coop` and unzip once. |
| `coop-forks.jar matches coop.jar` | The two jars carry different versions or different git commits. The row names the file it read, which is the jar the classpath entry points at rather than this folder's own when those differ. Delete `mods\coop` and unzip once. |
| `Game version` | Your Starsector is not the one the mod was built for. Part of the mod is compiled against the game's own classes, so the mod refuses to start a session on any other version and says `COOP-GAME`. The version is read out of the `Starting Starsector <version> launcher` line the game writes at the top of `starsector-core\starsector.log`, so before the game has run once here the row reads `unknown until the game has run once`. Ticking **Allow game version mismatch** under Settings → Developer drops it to a `WARN` and lets Launch Starsector work. |
| `settings file saves\common\coop_options.json.data` | The file exists and is not readable as plain JSON. The launcher refuses to overwrite it, because that would throw away every setting in it. |
| `Update available: <version>` | Not a failure. One request to GitHub's releases API at start, compared against the version baked into your jar, with an **Open release page** button on the row. It reads `Up to date: <version>` when you have the newest release, and `Update check: unavailable` with the reason when the request did not go through. |

**The `-Dcoop.*` warning is the one that will bite you.** A `-D` property on the `vmparams` line
outranks the settings file, so a leftover entry silently wins over everything you typed in the
launcher: an old port, an old address, a seed from a campaign you finished. The row names the exact
entries to delete. They get left behind by the developer launch scripts, so a normal install will not
have any.

Every row that says `FAIL` is a reason the session will not work, and Launch Starsector refuses while one is
outstanding, naming each one. A `WARN` row is a reason it will work differently than you meant.

### Settings, launching and logs

**Settings** in the header opens a separate window. **General** contains port mapping, HUD corner,
the log marker key and reconnect grace. **Developer** starts with the **Agent bridge** checkbox and
its port on one row, and goes on to wiretap sampling, interaction delay, diagnostics, frame profiling
and the existing developer flags. **Agent bridge** is off for normal play; ticking it starts the game
with a 127.0.0.1 socket open for the developer tooling, on port 7801 when this launcher hosts and
7802 when it joins, unless you type a port of your own in the field beside it. Unticking the box
leaves that port in the field for next time. **Allow game version mismatch** is
an unsupported testing override. **Start over inside the host's campaign** lets the guest adopt the
host's campaign ID once this launch. Both sectors must still match. Starting fresh leaves the
guest's previous progress behind.

**Launch Starsector** writes the settings, releases the launcher's listener and starts
`starsector.exe`. Press **Play** in the vanilla launcher that follows, then start or load the
campaign named on the setup screen. The button reads **Game running** while that process is open.
Closing the co-op launcher does not close the game.

**Logs** opens a separate, movable and resizable window. It can stay open during play and never
shrinks the setup screen. The launcher collects co-op log lines after launch even when this window
is closed. **Save a bug report** writes a ZIP to the Desktop; **Include my newest save** controls
whether the save is included. **Open log folder** opens `starsector-core`, and **Clear** clears the
display. `REPORTING.md` explains the report contents.

## 6. First session

1. Both of you: `vmparams` edited, mod ticked, and every install-check row reading `OK`.
2. Host: open `Coop Launcher.cmd`, press **Host a game**, select the campaign, and press
   **Check connection**. Use **Copy invite** to send the invitation to your partner.
3. Guest: press **Join a game**, **Paste invite**, then **Check connection**. The status area shows
   the result; **Details** explains any problem. The footer explains anything blocking launch.
4. Both press **Launch Starsector**, then **Play** in the vanilla launcher window.
5. Follow the save advice under each launcher's session card. Start **New Game** for a fresh campaign
   or load the named co-op save to continue. For a new game, the guest's **Continue** option names
   the host and its tooltip shows the seed applied from the invite.
6. Both games load paused into the lobby, with the guest's join steps listed as they pass. The host
   presses Start; a three second countdown runs; the clock starts.
7. The status line in the corner reads `HOST · waiting for guest`, then `session active` on both.

If it does not get that far, `CONNECT.md` is the next stop, and `REPORTING.md` says what to send.

## 7. Updating and uninstalling

**Both of you install the same download.** The handshake compares build identities as well as version
strings, so a matching version label alone does not make different builds compatible. A mismatch is
refused with `COOP-MODS`. A new release means both of you update before the next session.

The launcher checks at start and puts the answer in the install-check panel: `Update available:
<version>`, `Up to date: <version>`, or `Update check: unavailable` with the reason. It is one request
to GitHub's releases API and it never blocks the window. If you run LazyWizard's Version Checker, the
mod ships a `coop.version` file, so it reports there too.

The launcher checks GitHub's latest stable release. A preview marked **Pre-release** is outside that
check; use its release page and install its packaged ZIP manually on both PCs.

**A mod update can invalidate a co-op campaign in progress.** Save compatibility across releases is
not promised. Unless a release note says a save carries over, finish a campaign on the build you
started it on, or update together and start a new one.

A Starsector update overwrites `vmparams`, which drops the classpath entry from section 3. The
install check goes red again at the next launcher start and the **Fix** button on that row puts the
entry back.

To uninstall, delete `<Starsector>\mods\coop`. The classpath entry in `vmparams` can stay where it
is: the JVM ignores an entry pointing at a jar that is not there, so it costs nothing. Remove it if
you prefer a clean file. Two things do not go with the folder.
`saves\common\coop_options.json.data` lives in a Starsector folder rather than a mod folder, so
delete it by hand if you want your settings gone. And a campaign that was played in co-op needs the
mod to load at all, on both sides, from then on.

---

## 8. Why identical installs are required

Before a session starts, the host compares the guest's manifest with its own. A difference in the
following fields ends the connection and appears in the refusal message.

- The Starsector version string.
- The co-op mod's own build version and git commit, so the same version label on different source
  revisions does not pass. A build made from a modified checkout is stamped `<hash>-dirty`, which
  differs from the clean build's identity.
- The version and git commit reported by `coop-forks.jar`, separately from `coop.jar`.
- For every enabled mod: id, display name, version, declared game version, folder path as
  `mods/<name>`, and the list of jars it declares.
- For every enabled mod: a SHA-256 of its `mod_info.json` text, with line endings normalised so a
  CRLF/LF difference does not read as a mismatch.

Jar contents are not hashed. Starsector's script sandbox hands the mod no way to read jar bytes, so
two people who edited a mod's jar without touching its `mod_info.json` would pass this check. Install
mods from the same downloads and it does not come up.

Ironman is checked separately and rejects the session on its own, on either side.

## 9. Changing settings without the launcher

The launcher writes `saves\common\coop_options.json.data`, and that file is not private to it. The
in-game options page writes the same file, the mod reads it at every launch, and you can edit it in a
text editor. Everything below is that same set of values reached another way; a normal session needs
none of it.

### The "Coop Options" page

Open the intel screen, pick the **Coop** tag in the filter list, and open **Coop Options**. It sits
under the same tag as the session and stats pages and it is there from the first frame of a campaign
running under the mod, session or no session.

Three groups on it:

- **Session rules (host).** The rules this campaign is played under. They live in the campaign's own
  save and the host sends them to the guest, so both of you read the same value. The host presses the
  buttons; the guest reads each value with `(host setting)` after it and no button next to it.
- **Your preferences.** Local to your install and never sent to your partner: whether the link HUD is
  drawn, which corner it sits in, which key writes a log marker.
- **Connection (read at launch).** Host port, join address and port, router port mapping, password,
  display name. Nothing reads these once a session has started, so the buttons work only while no
  session is running; during a session each row says `takes effect at next launch` instead.

Changes in the last two groups are written to `saves\common\coop_options.json.data` for you, and
the page creates that file if you do not have one. A session rule goes into the campaign's save
instead, and your partner is told in their event feed: `Co-op: the host set <name> to <value>.`

Every setting row is a button rather than a text field, so the vocabulary is short: `Turn on` /
`Turn off` for a yes-or-no setting, `Change to <value>` to walk an enum, `Less` / `More` in 15 second
steps for the reconnect window, and `Clear` for the password. An address, a name, a marker key or a
new password still has to be typed into the settings file, and those rows print
`text setting - edit saves/common/coop_options.json.data` with no button. `Reset to defaults` at the
bottom puts everything back to the shipped values; pressed by a guest it resets only that guest's own
preferences.

Three changes stop and ask first, with a dialog that names what you lose rather than asking whether
you are sure: turning off the pause while a guest reads a screen, clearing the password, and moving
the reconnect grace.

### Reading a row

Every value carries a tag saying where it came from:

| Tag | Means |
|---|---|
| `(host setting)` | You are the guest, and this is one of the host's session rules. The missing button is the design, not a fault. |
| `(this campaign)` | A session rule this campaign has stored in its save. |
| `(command line)` | Set as `-Dcoop.<key>=` in `vmparams`, and that layer is the one supplying the value on screen, so the row is read-only. A campaign that has already stored its own value for a session rule reads `(this campaign)` instead, and the host can still change it. |
| `(your settings)` | It comes from your `saves\common\coop_options.json.data`. |
| `(default)` | Nothing has set it and you are reading the value the mod ships with. |

A session rule that cannot take effect the instant it changes shows `pending - applies <when>` under
it until the moment arrives: `next screen open/close`, `next connection attempt`, `next drop`, `next
battle result`, `next month tick`, `next colonization`. Nothing here applies backwards. The one that
comes up in play is the guest-screen pause: flip it while your partner has the map open and it waits
for them to close it, rather than pulling the pause out from under them.

### Rows that do nothing yet

Seven rows are on the page with the setting stored and the behaviour not built. They carry the note
`no effect in this build (key not wired; owner <phase>)`, and pressing the button changes the stored
value and nothing else. The phase in brackets is the part of the mod the key belongs to, not a
promise that it will start reading it. Five of them are session rules:

| Row | Owner in the note |
|---|---|
| Guest may pause the world | `Phase 25` |
| Allow joining a session in progress | `Phase 27` |
| Battle loot split | `Phase 22` |
| Colony income split | `Phase 24` |
| Guest asks before colonizing | `Phase 24` |

The other two are preferences: **Event feed detail** (`Phase 20.6`) and **Partner marker colour**
(`Phase 8`).

Two further session rules work, but not the way the rest of the group does. **Maximum guests** and
**Reconnect grace** both print
`each install reads its own value at launch; shown here so both players can see it`, because both are
read before any campaign exists. They are on the page so the two of you can compare them. Maximum
guests has no buttons at all: 1 is both its bounds in this build.

### The settings file

The same `coop.*` names live in a JSON file. Yours is here. The launcher updates it when you press
**Launch Starsector**, preserving preferences changed in-game that it does not control. The options
page creates it the first time you change a setting there, and you can write it yourself:

```text
<Starsector>\saves\common\coop_options.json.data
```

The `.data` on the end comes from Starsector, not from the mod: the engine appends it to every file
a mod writes into `saves\common`, so that is the name to look for and to type into your editor. What
is inside is plain JSON whatever the extension says.

Flat JSON, only the keys you want to change:

```json
{
	"coop.hostPort": 7777,
	"coop.password": "hullmod",
	"coop.playerName": "Ayo",
	"coop.hudCorner": "BL"
}
```

Numbers, booleans and strings are all accepted for any key; the value is validated after it is read,
not before. `saves\common` is a Starsector folder rather than a mod folder, which is the entire
reason the file lives there: it survives updating or reinstalling the mod.

The mod also ships a reference copy at `<Starsector>\mods\coop\data\config\coop_options.json`,
listing every file-backed key with its type, its range, its default, when a change takes effect and
which phase owns the behaviour. It is overwritten on every mod update, so your values do not go in
it.

Precedence, highest first:

1. `-Dcoop.<key>=<value>` on the launch command line
2. `saves\common\coop_options.json.data`
3. `mods\coop\data\config\coop_options.json`
4. the default compiled into the mod

Both files are read once at launch, so anything you type into them by hand needs a relaunch. A change
made on the options page skips that: the page rewrites your file and the mod re-reads the key on the
spot, though a connection setting is still only picked up when a session starts. A bad value never
stops the game: an integer outside its range is clamped to the nearest bound, anything else unusable
falls back to the default, and either way one warning goes to the log. An unrecognised key is also
logged and skipped.

**The role keys carry one extra rule.** If any of `coop.hostPort`, `coop.connectHost` or
`coop.connectPort` is given as `-D`, the role is decided by the `-D` layer alone and the file's role
keys are ignored. Without that, a `coop.hostPort` sitting in your settings file would combine with a
`-Dcoop.connectHost` on the command line into "Configure either host or guest coop startup
properties, not both", and a machine set up to host could never be launched as a guest. Every other
key keeps plain per-key precedence.

### Every setting

The same names work as JSON keys in the settings file and as `-D` properties on the `vmparams` line,
anywhere before ` -classpath `:

```text
... -Xss4m -Dcoop.hostPort=7777 -Dcoop.newGameSeed=MN-1234567890123456789 -classpath ..\mods\coop\jars\coop-forks.jar;janino.jar;...
```

That layer outranks the launcher, the options page and both files, which is the whole reason the
install check warns about a leftover `-Dcoop.*`. It is a developer path; a player has no reason to
use it.

**Connection, read at launch.** Per install, never synced.

| Key | Default | Meaning |
|---|---|---|
| `coop.hostPort` | unset | The TCP and UDP port to listen on, 1 to 65535. Setting it is what makes this install the host. Empty means "not hosting". |
| `coop.connectHost` | unset | The host's address to join as guest. Hostname, IPv4, or IPv6 (bare `2001:db8::1` or bracketed `[2001:db8::1]`, never with the port glued on). Empty means "not joining". |
| `coop.connectPort` | unset | The host's port. Required whenever `coop.connectHost` is set. |
| `coop.portMapping` | `auto` | `auto` asks the router to open the host port (UPnP first, NAT-PMP second). `off` skips it. Any other value as a `-D` stops the game at startup. Guests never map anything. |
| `coop.password` | none | Lobby password. Same string on both, empty for none. The guest proves it knows the password without sending it, but the rest of the traffic is plaintext: this stops strangers from joining an open port, it does not encrypt the session. |
| `coop.playerName` | your character's name | The name your partner sees in the HUD and on the session page. |

**Session rules.** The host owns these. A new campaign takes them from the host's install at its
first frame and stores them in its own save from then on, so editing them here does nothing to a
campaign already in progress; use the options page for that.

| Key | Default | Meaning |
|---|---|---|
| `coop.maxGuests` | `1` | Peer capacity. Anything other than 1 is clamped back to 1 with a warning in the log. |
| `coop.reconnectGraceSeconds` | `60` | How long a dropped link is held open before the session ends, 0 to 3600. `0` ends it on the first drop. Each side sets its own. |
| `coop.pauseOnGuestScreens` | `true` | Whether the world stops while a guest browses the vanilla auto-pause screens. `false` lets the world keep running. Interaction dialogs and combat pause either way. |
| `coop.allowGuestPause` | `true` | Whether the guest may pause the shared world. No effect in this build. |
| `coop.allowMidSessionJoin` | `true` | Whether a guest may join a campaign already in progress. No effect in this build. |
| `coop.lootSplit` | `equal` | How salvage from a jointly fought battle is divided. No effect in this build. |
| `coop.incomeSplit` | `equal` | `equal` splits colony income 50/50; `host-banks` pays it all to the host. No effect in this build. |
| `coop.guestColonizationConsent` | `false` | `true` makes a guest founding a colony ask the host first. No effect in this build. |

**Your preferences.** Local, never sent to your partner.

| Key | Default | Meaning |
|---|---|---|
| `coop.hud.disable` | `false` | `true` removes the co-op status line. Re-read while the game runs. |
| `coop.hudCorner` | `TR` | Which corner the status line sits in: `TR`, `TL`, `BR`, `BL`. Re-read while the game runs. |
| `coop.feedVerbosity` | `all` | How much of the co-op event feed is shown: `all`, `important`, `minimal`. No effect in this build. |
| `coop.partnerColor` | unset | Colour of your partner's presence marker. No effect in this build. |
| `coop.markKey` | `F11` | Which key writes a `COOP-MARK` line into both logs. An LWJGL key name (`F11`, `F9`, `HOME`); an unknown name is warned about in the log and falls back to `F11`. Read once when the game loads. |

**One-shot and diagnostic keys.** These never appear in the shipped defaults file, and a value for
one of them in `data\config\coop_options.json` is skipped with a warning. Your own settings file is
not off limits to them: the launcher's setup and Settings windows write them there, and at the next
launch the mod republishes each one it finds as the matching `-D` system property, unless a real `-D`
for that key is already on the `vmparams` line, which still wins. Editing one in by hand works the
same way.

| Key | Default | Meaning |
|---|---|---|
| `coop.newGameSeed` | unset | The sector seed used for world generation. Set the same value on both PCs, for example `MN-1234567890123456789`. |
| `coop.sectorSize` | unset | `small` or `normal`. Omit for the panel default (`normal`). Must match. |
| `coop.sectorAge` | unset | `young`, `average`, `old` or `mixed`. Omit for the panel default (`mixed`). Must match. |
| `coop.adoptCampaignId` | `false` | Guest only. Allows one campaign ID change this launch if the seed and sector fingerprint both match. |
| `coop.expectedCampaignId` | unset | The campaign id the invite is for. The mod says so when the save you load belongs to a different campaign or to none at all, and names the right one; it warns, never blocks. Struck from the file the same way. |
| `coop.allowGameVersionMismatch` | `false` | Lets the mod run on a Starsector other than the one it was built for. For testing a release candidate; nothing on that version is supported. |
| `coop.fullFidelityGuestSystem` | `true` | Kill switch for the full-fidelity guest-system driver. |
| `coop.ff.disable` | `false` | Forces the shared fast-forward lock unavailable. |
| `coop.clock.disable` | `false` | Turns off the clock reconciler and leaves calendar drift uncorrected. |
| `coop.debug.diagnostics` | `false` | Master switch for the dormant diagnostics: orbit dumps, dialog state, probes. |
| `coop.debug.bridge` | `0` | Port for the 127.0.0.1 agent bridge. `0` means no socket. The launcher writes it from the **Agent bridge** checkbox in Settings: unticked it is left out of the file, ticked with the port field at `0` it is `7801` on a host launch and `7802` on a guest one. |
| `coop.launcher.bridgeEnabled` | `false` | The **Agent bridge** checkbox, remembered between launches. The launcher reads it; the game does not. |
| `coop.launcher.bridgePort` | `0` | The port typed beside that checkbox, remembered between launches, `0` for the port that goes with the role. The launcher reads it; the game does not. |
| `coop.debug.wiretap` | `false` | Sampled message payloads plus per-type size histograms. |
| `coop.debug.wiretapSample` | `10` | With the wiretap on, log every Nth datagram per direction and type. |
| `coop.debug.frameProfile` | `false` | Per-frame pump profiler in the log. |
| `coop.debug.interactionDelayMs` | `0` | Makes the host hold every inbound interaction claim this many ms. A test instrument. |

Seed, size and age all feed the sector fingerprint the two games compare, so a difference in any of
them is caught at connect rather than discovered hours later. Setting host and guest properties on
the same install stops the game at startup with "Configure either host or guest coop startup
properties, not both".

The launcher's Settings window sets `coop.portMapping`, `coop.hudCorner`, `coop.markKey`,
`coop.reconnectGraceSeconds`, `coop.launcher.bridgeEnabled`, `coop.launcher.bridgePort`,
`coop.debug.bridge`, `coop.debug.wiretapSample`, `coop.debug.interactionDelayMs` and every Developer
flag checkbox. The Developer tab's checkboxes and spinners reach your settings file only when you
move them off their default; the General tab's four go in whatever you leave them at.
`coop.expectedCampaignId` is set by the host's **Campaign** drop-down and by the `cid` part of a
pasted invite, not by a field you can type into. `coop.password` and `coop.playerName` are Session
launcher fields. `coop.hud.disable`, `coop.maxGuests` and the session rules have no launcher field at all.

**To rejoin, load your own coordinated co-op autosave.** If the guest's save is gone, the guest can
choose **Settings → Developer → Start over inside the host's campaign** (`-AdoptCampaign` in the
dev scripts) and start a New Game with the host's seed. This changes only the campaign ID. It
cannot copy the host's world or recover the guest's progress. A new sector can still differ if a
mod adds random systems or the host's markets have changed. See [Limitations](LIMITATIONS.md#saves).

The startup log confirms the game removed the setting from disk so it won't carry over to another
launch. Permission stays active in the running game until it uses the override. A failed seed or
fingerprint check leaves the guest's campaign ID and that permission unchanged. The invite's
`coop.expectedCampaignId` helps you find the right save and is optional for adoption.

Cadences, gate semantics, the seed and campaign checks, combat auto-pause, host authority itself: not
options, and not going to become options. The shipped file names that list too, so you can tell a
missing setting from a deliberate one.
