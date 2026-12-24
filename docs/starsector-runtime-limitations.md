# Starsector Runtime Limitations

The co-op mod targets Starsector `0.98.5a-RC10`. The notes below describe the engine behavior it relies on and record earlier versions where the original check used one. The ledger in `COOP_MP_IMPLEMENTATION_PLAN_V1.md` keeps the history.

## Script sandbox

Mod scripts load through a guarded classloader. When the guard trips the UI shows:

```text
Fatal: File access and reflection are not allowed to scripts.
```

The class name that tripped it is in `starsector-core/starsector.log`.

### What the loader refuses

`com/fs/starfarer/loading/scripts/B.loadClass` (read off the shipped class, 2026-09-04) refuses every name that starts with `java.io`, `java.nio.file.File` or `java.lang.reflect`, minus an allow-list held in its constant pool:

- `java.io`: `BufferedInputStream`, `BufferedReader`, `FilterInputStream`, `InputStreamReader`, `Reader`, `Serializable`, `InvalidClassException`, `ObjectStreamException`, `InputStream`, `IOException`, `PrintStream`, `PrintWriter`, `ByteArrayInputStream`, `FilterOutputStream`, `OutputStream`, `Closeable`, `Flushable`, `StringReader`, `FileReader`.
- `java.nio.file`: `Path` and `Paths` pass (they do not start with `File`); `Files` and `FileSystems` do not.
- `java.lang.reflect`: `AnnotatedElement`, `InvocationTargetException`, `Type` and `GenericDeclaration` pass; everything else does not.

Types that have crashed the mod in practice: `ByteArrayOutputStream` (at object construction), `UncheckedIOException`, `StringWriter`, `EOFException`, `File`, `java.nio.file.Files`, and the `java.lang.reflect.Method` load inside Netty's `PlatformDependent0` initializer. `java.io.IOException` is on the allow-list and does not trip the guard.

### Project rules

These are a superset of the engine's list. The superset costs nothing and survives an engine update that trims the allow-list, but it is not an explanation for a crash; the list above is.

- No Netty or other reflection-heavy networking library in `mod_info.json`.
- No `java.io.*` in runtime campaign or network code. Plain arrays, strings and sandbox-proven JDK types instead.
- No `java.nio.file.*`, `java.net.URL.openStream()` or protection-domain jar inspection in handshake code.
- Field access on engine classes goes through `java.lang.invoke.MethodHandles`, never `java.lang.reflect`. Both compile and unit-test green; only the second one throws in-game.
- All networking is progressed from `EveryFrameScript.advance()` on the campaign thread. Mod-created daemon threads are not reliable: in two-client testing the `coop-net-*` threads disappeared while the game kept running and left the socket half-open.
- `CoopNetServiceSandboxCompatibilityTest` and `CoopHandshakeSandboxCompatibilityTest` pin the rules; keep them aligned with any change here.

### `SettingsAPI.loadText` works from inside the sandbox

`SettingsAPI.loadText(String, String modId)` is the engine's own text loader and is usable from campaign scripts (verified on both clients 2026-08-17). `CoopHandshakeManifest` hashes each enabled mod's `mod_info.json` through it with `CoopChecksum.sha256Text`, line endings normalized so a CRLF/LF checkout difference does not read as a mismatch. Two conditions are pinned by `CoopHandshakeSandboxCompatibilityTest`:

- The call catches `Throwable`, not a named checked exception, so a blocked `java.io` type can never be named in the calling class.
- A per-mod failure degrades to that mod's `UNAVAILABLE:script-sandbox` entry instead of throwing out of `capture()`, so one unreadable third-party mod cannot kill the handshake.

Jar checksums stay `UNAVAILABLE` permanently: no engine surface hands back jar bytes and the sandbox forbids opening them. The git-commit comparison and the Phase 6 sector fingerprint are the primary guards against a skewed install; the `mod_info.json` hashes are corroborating detail in the handshake diff.

## Classpath forks (`coop-forks.jar`)

Source forks under `data/scripts/com/fs/starfarer/api/impl/...` are not reliable for API classes that are already loaded. Forked engine classes that must override `starfarer.api.jar` are compiled into `jars/coop-forks.jar`, which the host and guest launch scripts prepend to the JVM `-classpath`.

- Forked classes load in the JVM system classloader; `coop.jar` loads in Starsector's child mod classloader. A fork cannot see child-loader classes or objects, so any helper a fork uses must also be built into `coop-forks.jar` and excluded from `coop.jar`. Helpers there include `coop.rng.CoopRandom` (reads only the JVM `coop.newGameSeed` property), `coop.presence.CoopPresenceRegistry` (guest presence), `coop.ambient.CoopSlipstreamFadeBridge` (transient fade ownership and native sweep cursors), `coop.ambient.CoopWreckBridge` (transient Guest role and native wreck ownership guards), and `coop.storm` (M4 bridge/grid/snapshot/control types). `build.gradle` compiles those directories into the `forks` source set and excludes them from `coop.jar`, along with the generated `CoopForksBuildInfo` stamp. The bridges compile against the fork output, which precedes the API jar on the main and test classpaths.
- `CoopPresenceRegistry` also owns the pinned-version guard (`PINNED_VERSION` + `getForFork(String)`): one constant to change on a Starsector version bump, one verdict logged per process, and on a mismatch every presence term goes silent and the forks behave as stock.
- Every presence edit is additive, guarded on `presence != null`, and adds no instance field, because the forked managers are save-serialised `EveryFrameScript`s.
- Re-fork procedure after an engine update: copy the new vanilla source over the fork byte-identically, diff to confirm, then re-apply only the `COOP FORK`-tagged hunks listed in the file's header banner. Whitespace-only blank-line hunks in that diff are editor normalisation.
- New forks go under `forks/`, never under `data/scripts/`.

RNG forks: `Misc` (seeds `Misc.random` from `CoopRandom.ofOrDefault("Misc.random")`, replaces `genRandomSeed()`'s `System.nanoTime()` entropy with the session seed while keeping vanilla's `seedUniquifier()` counter), `GateHaulerLocation` and `NamelessRock` (swap `StarSystemGenerator.random` for an independent topic-keyed stream for the duration of `generate()`), `AbyssalRogueStellarObjectEPEC` (reseeds `data.random` by encounter id and rounded hyperspace coordinates; abyss parity only, not part of the fingerprint). Presence forks: `RouteManager`, `PlayerVisibleFleetManager`, `DisposableFleetManager`, `SourceBasedFleetManager`, `DisposableHostileActivityFleetManager`, `DisposableThreatFleetManager`.

Fade forks: `velfield.SlipstreamTerrainPlugin2` and `abilities.GenerateSlipsurgeAbility`. For registered non-dynamic terrain, they delegate only segment faders, spawn/despawn counters and the surge fade-in sweep to fixed campaign-clock steps. Physics, particles and sound retain native updates; unregistered terrain retains vanilla fade behavior. The system-loader registry is transient, the native classes gain no saved fields, and a pinned-version plus loaded-hook check fails loudly if the expected forks are missing. Guest steps suppress native expiry installation: the host's `STREAM_REMOVE` owns replicated terrain lifetime.

Wreck forks: `events.nearby.NearbyEventsEvent` suppresses only Guest floating-wreck rolls; the Host runs the native roll around its player and around a Guest in hyperspace when Host is elsewhere or the fleets are at least 10,000 su apart. This cutoff separates two native spawn neighborhoods of at most 5,000 su radius. Distress-call logic is unchanged. `DerelictShipEntityPlugin` skips native updates for tagged Guest replicas and extends Host expiry visibility to the Guest presence in the same location. The slipstream fork skips Guest replica wreck impulses. The forks add no instance fields and use the pinned-version role/presence guards; Guest mode is set before the first native campaign frame, including the lobby.

`rulecmd.salvage.special.TransmitterTrapSpecial` adds the native alarm boundary: a managed Guest wreck records `$coopWreckTrapActivated` instead of creating or redirecting a local fleet. The Host runs the native trap outcome with the Guest as the target, then ordinary NPC replication carries the fleet. Unmanaged native alarms retain their local-player path, and the fork adds no instance fields.

The `Misc` fork binds its field and logs its `[COOP-FORK] Misc fork active...` probe during core data loading, about ten seconds before any mod plugin exists, so the seeding only lands in time on the `-Dcoop.newGameSeed` path. The Phase 31 launcher's seed lives in `saves/common/coop_options.json.data` and becomes a system property only when `CoopModPlugin.onApplicationLoad` republishes it; on that path the probe legitimately reads `coopSession=false` and `CoopModPlugin.rebindTheForkedSharedRandom` writes the field afterwards. The line that proves the seed took is `Coop reseeded the forked Misc.random`, not the probe.

## Seed lock and sector fingerprint

- The vanilla new-game seed field is not enough for automated two-client runs. `coop.seed.CoopSectorProcGen`, registered through `data/config/settings.json`, applies `coop.newGameSeed` to `CharacterCreationData` (`setSeed(long)` + `setSeedString(String)`, via `CoopSeedSync`) at the top of both `prepare()` and `generate()`, and forces `sector.setSeedString` after generation so the saved sector carries the coop seed string.
- Derived seed longs must be positive: `SectorProcGen.prepare()` only seeds `StarSystemGenerator.random` when `data.getSeed() > 0`, so the SHA-256-derived long is masked with `Long.MAX_VALUE`.
- `CoopSectorFingerprint` is a session-start tripwire, not a world-equality proof. It covers permanent system id, market id, market size, faction id and rounded hyperspace anchor coordinates. Systems tagged `Tags.TEMPORARY_LOCATION` and their markets are excluded: abyssal encounters are runtime outcomes, and a host loading a save that contains one must still accept a guest that has not received it. Filtering the markets also prevents a temporary system's market from entering a permanent system's fingerprint when both have the id `deep space`. Hidden markets remain excluded (`MarketAPI.isHidden()`: pirate and Pather bases with engine-minted ids, replicated host-authoritatively instead); visible permanent markets, including player colonies, retain the size and faction checks. The verified matching fingerprint on a fresh two-client game had 272 entries.
- The guest's optional `HANDSHAKE_MANIFEST.fingerprintHint` selects diagnostics only. If it differs, the host includes `sectorEntries` and `taggedSystems` in `SEED_LOCK_REQUEST`. A fingerprint rejection carries the sender's own rows. Each snapshot is limited to 64 KiB of UTF-8 before JSON escaping and 4,096 lines per field. Both logs retain the local canonical dump. When the rows reproduce the rejected hashes, the doctor reports counts and up to eight examples per side. The mod hint requires every unmatched entry to be a system without a visible market tagged `THEME_HIDDEN` or `NOT_RANDOM_MISSION_TARGET`. These tags never exempt a permanent system from verification.

**Mutability contract.** `marketSize` and `factionId` are mutable campaign state and are in the fingerprint deliberately: it is re-validated on every session start, including loaded-save reconnects, so those fields prove both saves evolved identically. Any feature that mutates market size, faction ownership or market existence must ship with replication of that mutation to the guest's save, or the next reconnect hard-rejects with no heal path. Player colonization (Phase 24) and decivilization (`WORLD_DELTA(DECIV)`) are the two vectors so far. The fix for a tripped fingerprint is always to add the missing replication, never to relax the check; splitting structural and mutable fingerprints was considered in Phase 6b and rejected for that reason. Related: seeds are gen-time only, runtime RNG is replicated and never re-seeded (per-script audit in plan Phase 13).

## Save serialization

Persistent campaign scripts are serialized into saves by XStream. A persistent `CoopNetPump` made XStream walk into runtime networking state (`AtomicReference` among others) and every new game failed with:

```text
Error creating new game:
Error saving game.
No converter available
```

Rules: install `CoopNetPump` with `SectorAPI.addTransientScript()`, remove both persistent and transient old pump instances before installing a fresh one, and never store sockets, channels, threads, queues or other transport objects in saved campaign state.

## Transport

- Host: non-blocking `ServerSocketChannel`. Guest: non-blocking `SocketChannel`. Both sides: one `DatagramChannel` for the UDP path, deliberately not `connect()`ed so an ICMP error does not poison the channel. No `Selector`, no worker thread.
- Frames are UTF-8 JSON, capped at `CoopNetService.MAX_FRAME_BYTES` (1 MB). `CoopCampaignReplicator.SNAPSHOT_WARN_BYTES` (256 KB) and `SNAPSHOT_MAX_BYTES` mirror that cap by value, not by reference; changing the frame cap means changing both.
- Guest connect attempts retry, because host and guest campaign loads are not ordered.

### The pump does not run during combat or while a save is written

`CoopNetPump` is an `EveryFrameScript` on the campaign engine. Combat runs on a different screen and `saveGame` blocks the thread that would tick the pump, so during either one nothing is read or sent. A save is a few seconds on a fast machine and past 15 s on a slow one with a large sector, which is the link-death threshold.

Link death is therefore declared on inbound TCP silence (`CoopLinkQuality.DEAD_TCP_SILENCE_MILLIS`, 15 s), with three exemptions evaluated in `CoopLinkQuality.evaluateLinkDeath` and acted on by `CoopNetPump.maybeDeclareLinkDead` on the 1 s supervision cadence: the peer is in a battle (the battle bridge's `isRemoteBattleActive`, cleared after `REMOTE_BATTLE_SILENCE_TIMEOUT_MILLIS` = 30 s of silence so a mid-combat drop cannot leave a phantom, or the shared combat pause intent), a save checkpoint passed within `DEATH_SAVE_EXEMPT_MILLIS` (60 s), or this process itself stalled (a frame gap over `LOCAL_STALL_FRAME_GAP_MILLIS` = 5 s, with the exemption held for a further 15 s after the stall ends). The peer's own save has no natural signal, since the saving side is the one that goes quiet, so both roles send a `STALL_NOTICE` from `beforeGameSave` and flush it before the block starts.

### A throttled game window runs its clock slow

Starsector caps per-frame `dt`. A minimized or background window gets fewer frames, so its campaign clock falls behind wall time, and from the other client's point of view the throttled side is behind. In the 2026-09-02 QA matrix the guest read up to 2.5 game-days ahead of a minimized host; the clock reconciler pulled it back to 0.01 game-days once both windows were visible. Only reachable with both games on one PC, which is what a two-instance test session is. Rule for testers: keep both windows restored and visible.

### Port mapping (UPnP IGD, NAT-PMP fallback)

- `CoopPortMapper` is a non-blocking NIO state machine driven one slice per campaign frame: no thread, no `HttpURLConnection` (that needs `java.io`). UPnP IGD first, NAT-PMP when SSDP finds nothing or UPnP refuses; PCP is documented-not-implemented. If the router's "external" address is private or in `100.64.0.0/10` the mapping is real but useless (CGNAT), and that verdict is reported as such.
- The lease is `LEASE_SECONDS` (3600), renewed every 30 min. Release runs from `CoopModPlugin.onGameLoad` through `CoopNetPump.shutdownPortMapper()`, because that is the only teardown hook the engine gives a mod (no quit-to-menu or exit callback), and `CoopPortMapper.shutdown()` drives the release as a bounded busy loop (1.2 s budget) since there is no thread to wait on. A process that exits without reaching it leaves the mapping to expire with the lease. A router that rejects timed leases (`UPnPError 725`) gets a permanent mapping instead, which the shutdown path still deletes; a crash leaves that one open until the next launch.
- A gateway response over `MAX_RESPONSE_BYTES` (256 KB) is abandoned and the exchange settles as failed. Real device descriptors and SOAP replies are a few kilobytes; the cap stops a streaming or hostile device from growing a buffer on the campaign thread. The log names the limit that was hit.

## Campaign time

### Control enum-constant names

`InputEventAPI.isControlActivated/isControlDownEvent/isControlUpEvent(String)` resolve the argument with `Enum.valueOf` on the obfuscated control enum (`com.fs.starfarer.title.<obf>$oo` in `starsector-core/starfarer_obf.jar`). An unknown name throws `IllegalArgumentException: No enum constant ...` and, uncaught, becomes a Fatal dialog back to the title screen.

- Campaign pause is `GENERAL_PAUSE`, not `PAUSE`. Passing `"PAUSE"` crashed the client.
- Campaign fast-forward is `FAST_FORWARD`; combat slow-mo is `GO_SLOW`.
- To list them: extract the `$oo` class from `starfarer_obf.jar` and run `javap -v <class> | grep "= Utf8"` (constants like `CORE_*`, `CMENU_*`, `C2_*`).
- `CoopCampaignInputBlocker` wraps the lookups in `try/catch (IllegalArgumentException)`, but the unit tests mock `InputEventAPI` with arbitrary strings, so a wrong name passes tests and crashes the real engine. Tests must assert against the real constant names.

### Fast-forward

Vanilla has two fast-forward input modes. The settings checkbox `Campaign "speed up time" is a toggle` controls a static boolean on `com.fs.starfarer.settings.StarfarerSettings`. On 0.98.5a-RC10, `CampaignState.processInput` calls `Oo0000()Z` to read the flag. The setter `ö00000(Z)V` writes the same field. `CoopFastForwardLock` binds both methods by their exact signatures.

**Hold mode** (vanilla default) cannot be mirrored or blocked from a mod. The loop lives in obfuscated `CampaignState.advance(float, ...)`, polls the Shift key directly and calls `CampaignEngine.advance()` twice per frame. Consuming the `FAST_FORWARD` input event does not stop it. `SectorAPI.isInFastAdvance()` and `isFastForwardIteration()` both read `false` from an `EveryFrameScript` while it runs, `setFastForwardIteration` is overwritten every frame, and `setInFastAdvance(true)` sticks but does not change the clock rate (it drives a separate extra `CampaignClock.advance()`, the ">>" path). The only public read is `CampaignUIAPI.isFastForward()`.

**Toggle mode** skips the per-frame key poll. The persistent private field `CampaignState.fastForward` is flipped only by a consumable `FAST_FORWARD` key event, so the guest's pre-core event consumption blocks it and a `MethodHandles` write sticks. The speed loop is `iters = fastForward ? Math.round(getFloat("campaignSpeedupMult")) : 1` with a live `getFloat` per frame, so the multiplier is settable at runtime through public `SettingsAPI.setFloat`.

What the mod does (`coop.time.CoopFastForwardLock`): forces toggle mode and `campaignSpeedupMult = SESSION_MULT` (2) on both roles for the life of a session, mirrors the host's `fastForward` field onto the guest from `CoopTimeLock.apply`, and restores the player's own toggle preference at session end. If the handles fail to resolve, or `-Dcoop.ff.disable=true` is set, the lock goes sticky-unavailable and the session runs at a runtime 1x lock instead.

Two caveats on the forced toggle flag, which is process-wide and set false by the class initializer:

1. The restore runs from the pump's per-frame `syncFastForwardLock` on the first campaign frame with the session inactive, so it needs the pump to tick after the session ends. Leaving the campaign mid-session (exit to menu, load another save) leaves toggle mode on until the next coop session ends or the game restarts. Hold-Shift then acts as a tap toggle. Harmless; recognise a "my Shift became a toggle" report.
2. If the player opens the vanilla settings menu during a session and applies, vanilla writes the forced-true value to its settings file, and the mod cannot tell.

`CoopNpcThreatWatcher.handoffMargin` takes the campaign speed multiplier (read per scan off `CampaignUIAPI.isFastForward()`, clamped at 1 so it can only widen the band): at 2x a chaser covers twice the distance inside the same RTT budget, and a margin sized for 1x fired the pre-contact handoff after contact. The `p95 <= 0` loopback case keeps the flat `CONTACT_MARGIN_SU`, which covers measurement noise, not travel.

### The campaign clock

`CampaignClockAPI.getCal()` is public and returns the `private transient GregorianCalendar cal` that `com.fs.starfarer.campaign.CampaignClock` (`DoNotObfuscate`) uses as its source of truth, so the clock is writable with `cal.setTimeInMillis(...)`. The cached `private long timestamp` is the only persisted representation and needs a `MethodHandles` setter; both are written together, `cal` first (javap dump: `K:\Starsector\tmp_ff_analysis\CampaignClock.javap.txt`). `createClock(long)` makes a detached clock that cannot be installed, and `SectorAPI` has no `setClock`.

`CampaignClock.advance(float)` int-truncates calendar-seconds per frame, so two clocks drift apart structurally even at a shared rate. `coop.time.CoopClockReconciler` (guest-only) corrects accumulated in-session drift with a bounded monotonic slew and forward-only snaps; `-Dcoop.clock.disable=true` or any handle failure falls back to uncorrected drift with one logged warning. Writing the clock does not move an on-screen orbit: every orbit class integrates a private `currAngle` from the frame dt and never reads the clock's absolute value. The 1 Hz orbit snap owns that.

The reconciler does not close the connect-time gap and does not do late-join catch-up. That gap is prevented instead: `CoopNetPump.maybeHoldPausedUntilSessionReady()` holds the local clock paused on both roles from the moment the client takes a coop role until the session is playable (peer connected, handshake validated, seed lock done), evaluated every frame with no timeout, so no time passes during connect, handshake and seed lock. The guest skips the hold while its own interaction dialog is open (forcing `setPaused` under a dialog freezes the trade-tab exit). Afterwards the host's pause state mirrors to the guest (residual offset = network latency). `setPaused`/`isPaused` is read by the engine every frame, so the guest pause lock is a real lever.

## Title screen, new game, rejoin

### The "New Game" button cannot be renamed

The label is a string constant inside the obfuscated title-screen class (`com.fs.starfarer.title.C`). It is not in `data/strings` or `settings.json`, and the title screen is built before `onApplicationLoad` returns, so no mod hook reaches it. The coop cue lives on the new-game dialog's Continue option instead (`coop.newgame.CoopNewGameDialogPlugin`, registered through the `newGameDialogPlugin` key the mod's `settings.json` already owns for procgen).

### The new-game options panel is one atomic widget

`VisualPanelAPI.showNewGameOptionsPanel(data)` is the only entry point for name, portrait, gender, seed field, sector size and star age. There is no per-field enable/disable, and the panel writes seed, `sectorSize` and `sectorAge` back onto `CharacterCreationData` whenever its state changes. The plugin pins the coop values on `init`, on every `advance` frame, and once more on Continue; procgen reads the data object last, so the last write wins.

### Do not re-show the text panel next to the options panel

`NewGameDialogPluginImpl.init` ends with `dialog.hideTextPanel()`. Calling `showTextPanel()` after it reserves the left column, pushes the options panel right of center, and the added paragraph still does not render. Tried and reverted 2026-09-02.

### Player-faction fleet names carry the faction article

Vanilla renders every fleet as `<faction display name with article> <fleet name>`, and `data/world/factions/player.faction` sets `displayNameWithArticle` to `Your`. A player-faction fleet named `Alice` shows as "Your Alice"; once colonies name the faction it becomes "<Faction> Alice". The partner's mirror fleet is named `partner <Name>` so both prefixes read as a sentence. Any future player-faction fleet the mod names needs a noun phrase, not a bare name.

### Guest rejoin is by loading the coordinated autosave

A guest that quit mid-session rejoins by loading the coordinated autosave. For a fresh guest, `launch-guest.ps1 -AdoptCampaign` (`-Dcoop.adoptCampaignId=true`) permits adoption of an existing host campaign ID once. Every adoption requires a matching seed and sector fingerprint. A rejection leaves the guest ID and in-process permission intact. The launcher's file setting is cleared separately at startup.

Which save folder holds which campaign is not derivable from the engine's slot list: folders are named `save_<character>_<random>` and `descriptor.xml` carries no campaign id. `CoopSaveIndex` writes one row per save to `saves/common/coop_saves.json.data` from `afterGameSave`, keyed by the sector-persistent `coop.campaignId`, and the launcher reads it. Two engine facts behind it: `SectorAPI` has no `getSaveDirName()` (it is on `CampaignEngine`, `DoNotObfuscate`, reached through `MethodHandles.privateLookupIn`), and the engine swaps `saveDirName` to a fresh folder for the duration of an autosave or save-as, restoring it after the routine returns, so the value has to be read inside the hook every time and never cached. When the handle cannot be resolved the row is written without a folder name and the launcher falls back to matching `characterName` plus `gameDateTimestamp` against each `descriptor.xml`. Manual fallback: grep the host campaign id from the reject line across `saves/save_*/campaign.xml`.

## Runtime randomness: accepted divergences

A shared seed only guarantees identical draw sequences while both clients execute the same code in lockstep, and lockstep ends the moment the campaign runs: the guest sim is suppressed, frame timing differs, and call order diverges after the first runtime draw. Every runtime-random site gets one of three treatments: replicate the outcome, suppress the generator, or accept the divergence. The accepted cases follow. The ownership argument behind most of them: own fleets are owner-authoritative and NPC mirrors are position-forced echoes, so an effect that only touches the fleet it hits never touches shared state.

### Hyperspace storm cells

Opt-in `storms.execution` observes returned native boost installation, velocity writes and CR/hull-damage calls, with separate owner/mirror guard counts and a bounded primitive journal. `HyperStormBoost` has a pinned observer-only fork with unchanged native saved fields. The probe requires diagnostics plus the configured bridge, resets with campaign/session ownership and never executes effects from queries. Native acceptance still needs positive owner execution and relevant mirror exposure; zero counters alone are insufficient evidence.

The native fleet velocity setter writes its movement-module vector; the public entity velocity getter is synchronized later in `CampaignFleet.advance`. Immediate post-set getter deltas can therefore be zero despite a returned native boost call. Execution counters establish call paths and owner isolation; those deltas do not measure requested impulse or causal acceleration. Execution evidence and open visual gates are recorded in the [M4/M5 acceptance report](P26_M45_MCP_ACCEPTANCE_2026-10-31.md).

Vanilla `HyperspaceTerrainPlugin` + `HyperspaceAutomaton` independently reseed grids and create player-local trackers. Storms affect burn boost and CR, not just visuals. M4 implements Host-owned weather through pinned native forks; native acceptance remains bounded as recorded in the [M4 report](P26_M4_NATIVE_ACCEPTANCE_2026-10-26.md). Host retains actual native timers, carry-over and rates across both viewer windows; Guest applies full snapshots and projects from their authoritative frame anchor. Strike/boost/damage rolls remain owner-local, and mirrors never receive a physical strike. Exact flash brightness is outside shared-phase equality.

A 250 ms scan publishes native phase, membership, epoch, maxima, rate, grid-generation and forced timer changes. Predictable timer-only advancement reuses the published absolute checkpoint; a fresh complete checkpoint resynchronizes timers every five seconds. Guest projects timers between publications. Host save serialization records unpublished timer progress so a canonical Host save adopted by Guest does not apply it twice. Complete Guest application retains its validated tracker-map replacement.

Guest native surge expansion requests `extraRadius=16000,timeScale=5`, then sends one `extraRadius=0,timeScale=1` clear when expansion ends. The refresh lease uses unpaused campaign time. A separate bounded 1.7-day recent-surge source permits native OFF effects from the private stream's remaining lifetime. Coverage controls update existing-row rates without advancing phases. Random WANE transitions and canonical OFF can trail by a 250 ms poll plus transport delivery; exact phase checks require a current complete checkpoint after pausing, not raw matching query clocks alone.

A live Guest-private native tail re-advertises neutral `SURGE_SOURCE` evidence before OFF controls after reset/load. The native caller excludes shared replicas, dynamic streams and other profiles; Host validates the actor, revision and position. This renews only transient source authorization, preserving native tail clearing without restarting the accelerated window or creating Host surge geometry.

M4 retains native class names and serialization hooks. A mod-side subclass loses native package-private `writeReplace` callbacks under bundled XStream; automaton `readResolve` is package-private too. The user authorized an M4-only existing-save exception: primitive generation/revision/frame/epoch/rate fields may be added, with bounded defaults for old saves. Callbacks, transport and caches remain transient. This does not broaden general save-upgrade policy or promise downgrades. World/authority send full grid-plus-tracker revisions and validated Guest clearing/surge controls; missing native terrain is unavailable, never a zero grid. Strict pure `storms` diagnostics compare matching raw clocks and revision/frame anchors at the same global indices. The dated reports retain the separate restore, phase, physical-execution and visual gates; bounded passes do not imply complete physical or visual acceptance.

Snapshots exceeding one frame use storm-specific `STORM_PART1:revision:index:count:totalChars:sha256:piece` fragments inside `STORM_SET`/`STORM_GRID` only. Pieces are 512 KiB, at most 48 parts and 24 MiB encoded total, with a 16 MiB inflated binary cap. Every frame is checked before enqueue; one bounded transient assembly (60-second timeout) checks duplicate consistency, length, SHA and the full native DTO before atomic application. Reset/resume discards incomplete assembly state. `STORM_CONTROL` remains small and unfragmented; this is not a generic transport chunker.

### Star-corona and pulsar flares

`FlareManager` uses a local `Random`. A flare affects only the fleet it hits; this remains an accepted divergence.

### Slipstream networks

`SlipstreamManager.random` (`SlipstreamManager.java:442`) is `new Random()`, minted per client when the manager is constructed and serialized into each save; `random = Misc.random` happens only under `DebugFlags.SLIPSTREAM_DEBUG`. Monthly layout draws fire from an `IntervalUtil(1f, 2f)` with a random phase, so the number and timing of draws differ per client even from identical RNG state. A per-month-reseed fork was rejected: outcomes would still depend on per-client `addStream` call counts, and removing that dependence means restructuring gameplay logic, which the fork rules forbid.

Host captures non-dynamic stream polylines, non-color params, live segment faders and protected fade noise/counters. Guest sweeps native seasonal streams before suppressing `SlipstreamManager`, then mirrors Host terrain. The sweep retries at least 250 ms apart and degrades after three failures; NPC suppression and mirroring continue independently. Degraded cleanup can leave unreadable local seasonal terrain until a fresh session retries it. Connect/resume sends a manifest and per-stream upserts. Same-geometry upserts preserve local discovery.

Host slipsurges replicate; Guest-created surge terrain stays local and survives manifest cleanup. Version 2 non-dynamic stream records carry the native surge cursor and fixed fade-clock origin/tick. Both clients commit 1/120-second fade steps after calendar reconciliation; the sweep uses Host's hyperspace mode. Active transitions receive full checkpoints every 250 ms and one final settled checkpoint; mature streams stay quiet. A changed native despawn schedule sends a complete checkpoint, keeping counters, faders and sweep state atomic. Dated M1 native acceptance is recorded in the plan.

M5 adds `Kind.TRAIL` to the existing v2 records for exact tagged native Leviathan/Calf trails. One-segment births, append/trim, width, brightness multipliers and faders are polled every 250 ms; changed records update in place, while an idle trail ignores its changing capture timestamp. Guest holds each received shape/fader checkpoint; polling and network growth lag is the user-approved approximation. Discovery remains local on retained points, Host growth remains native, and unknown dynamic streams stay excluded. A bounded history of exact recent Host-published trail circles validates M4 clears during width growth without widening the general geometry tolerance. Trail ownership/history is transient and resets on load, role/session replacement and removal. Bounded M5 MCP lifecycle/travel and weather-control acceptance pass; visual acceptance and the dated report’s evidence limits remain open.

Cross-client location identity uses `CoopLocations.keyOf`: a star system's optional unique id when present, otherwise its engine id. This distinguishes Nameless Rock (`nameless_rock_location`) and temporary abyssal systems from Gate Hauler even though each has the raw engine id `deep space`. Hyperspace retains its engine id. M2 must set the replica's optional unique id to the host instance id and invalidate the location cache on create/remove.

On 0.98.5a-RC10, native seasonal slipstreams turn over once per cycle by default. `SlipstreamManager.addStream(month, cycle)` uses both values to pick stream direction. A call creates no terrain when every configured route has `wasUsed=true`. Removing terrain leaves that flag set. The host-only `streamadd` action passes the current campaign month and cycle and reports whether the call created terrain. With `rearmUsedRoute:true`, the action temporarily rearms one route after all seasonal terrain is gone and all configured routes are used, then restores the flag in `finally`.

Future fade anchors defer until Guest's calendar reaches their committed tick, including paused checkpoints. Version 2 intentionally holds Host's paused native phase when Guest's calendar is ahead. Active comparisons use the current Host origin/tick, native fade/sweep phase and Host mode, with a reachable Guest clock. A reachable Guest must converge at a frozen Host within five wall-clock seconds; the intensity limit is 0.05. A settled phase mismatch is a failure. Mature completion checks geometry and final settled state instead of a continuously refreshed grid tick: no fade noise, every fader fully in (`IDLE` or native terminal `IN` with no bounce), and the native sweep finished. Unfinished fades or cursors cannot use that exception. Raw calendars and normal clock-coupling offsets remain separate observations; natural controls use no calendar writes after their trigger.

A 400-segment active-fade fixture encodes to a 27,856-byte TCP envelope, or 779,968 bytes/s for seven active streams at 4 Hz before TCP overhead. This is a fixture calculation for active transition traffic, not a measured sustained network rate. Mature streams and unchanged trails stay quiet. M1 decisions, native gates and the user's acceptance are retained in [Phase 26](COOP_MP_IMPLEMENTATION_PLAN_V1.md#task-3-m1-live-acceptance-gate).

### Floating hyperspace wrecks

`NearbyEventsEvent.maybeSpawnDerelictShip()` rolls around the local player with `Math.random()` and `new Random()`, placing a wreck 3,000 to 5,000 su away and assigning native salvage. It is a `BaseEventPlugin` inside the campaign event manager, so the standalone NPC-script suppressor does not remove it. Matching seed fingerprints cover permanent systems and markets, not wreck equality. Runtime engine ids cannot safely identify the same wreck on another client.

The shared-wreck correction covers floating hyperspace `wreck` entities with the exact native `DerelictShipEntityPlugin`. Host snapshots carry pose, native age/lifetime and resolved recovery/salvage data under `$coopWreckId`; the Guest keeps local discovery and waits for Host removal. Guest salvage reports canonical consumption and stores `$coopWreckConsumedIds` tombstones before another upsert can resurrect the object. Full manifests repair connect/resume and remove unmatched legacy Guest wrecks only after every record applied successfully; an open salvage interaction defers migration. Natural expiry and remote manifest absence no longer append consumption tombstones. Genuine consumption and mutation guards remain saved. Legacy ids stay intact because their original causes cannot safely be distinguished; an old aggregate count/byte threshold no longer disables the feature. Wire sizes, pending queues and structural validation stay bounded.

An interaction can change ship-recovery or special-salvage state without consuming the wreck. These partial updates use the expected Host revision as a compare-and-swap guard; a stale Guest update cannot overwrite a newer Host interaction. A Guest transmitter-trap activation is handled on the Host with the Guest fleet as its target. Same-session sequence floors reject stale membership and lifecycle messages. The plan retains the user-accepted native gates and the limits of the observed evidence.

### Abyssal encounter replay

P26 M2 implements Host-owned rogue-object and dire-hint temporary systems and has passed native acceptance. The parent EPEC records the effective generation seed and original branch inputs. The Guest replays base geometry from that seed, forces the resolved Host threat tag and applies captured specials instead of drawing against local `UniqueEncounterData`, timeouts or pity counters. Names and catalog ids remain cosmetic. Namespaced original entity membership and the Host's optional unique system id let existing fleet, orbit, survey and consumption paths resolve the same encounter. Saved primitive recipe/overlay strings retain tombstones and exploration state through reconnect and reload. Guest native hint edits and missing original members are compared against saved Host baselines before a new set is applied.

Native centers and hyperspace anchors are `BaseLocation.LocationToken` pseudo-entities. The engine's sector-wide lookup can cast them to `BaseCampaignEntity` and throw, even though the location-level lookup succeeds. M2 keeps native ids and stores composite wire keys in `$coopEncEntityId`; `CoopEntityIds` resolves them from local membership. The bridge requires canonical and local lookup success, and reports the unsafe native global lookup separately.

Native dire generation sets a ghost wreck's circular orbit, then places it at its planet's position and velocity until orbit advancement. Guest replay restores that final captured pose after installing the orbit. Its one-second orbit updates also carry current Host position, velocity and facing: setting the native orbit angle immediately recomputes position even while paused, and native facing advances only in the local player's current location.

The saved creation recipe does not track elapsed orbit phase. Fresh replicas of progressed offscreen encounters therefore receive a current orbit batch with `ENC_SET`, retained through creation retries and applied after the recipe/overlay. Later phase correction follows the existing occupied-system orbit cadence; the orbit batch does not trigger continuous full encounter manifests.

Native rules store `$visited` as String `"true"`/`"false"`. Encounter capture normalizes that field to Boolean wire data without changing native local memory. True visits merge monotonically. Native black-hole interaction clears `$abyssalBlackHoleReadings` and sets `$abyssalBlackHoleReadingsRevisit`; the shared overlay carries that terminal state, which takes precedence over stale initial readings in full sets and reliable deltas. This prevents a completed branch from being rearmed during saved-overlay replay.

`StrandedGiveTJScript` is native per-player escape progression. With no usable jump exit and no Transverse Jump ability, it opens `StrandedInDeepSpace` after 60 seconds of accumulated local script time; that timer survives saves. Completing the conversation grants the local player Transverse Jump and sets its native one-use extra-CR flag. It does not activate the ability. This rescue remains available on Guest.

NPC and Threat mirrors replicate identity, roster, location and motion. Their native assignments and assignment target ids are not replayed. M2's orbit-reference gate therefore checks canonical world body/focus resolution separately from NPC fleet membership and movement.

Only the exact native parent and dire-hint creators are supported. Systems generated before capture, including pre-P26 saves and metadata-only systems already present at Host load, are logged and skipped; their original consumed members and resolved specials cannot be recovered safely. The saved co-op despawner applies the native ten-day/five-LY criteria to both players and retains a saved hold for a Guest who ended a session inside. Host and role NONE can progress its native criteria; Guest cannot expire authoritative systems. Co-op-only pause remains the product policy, and solo progression acceptance is outside the agreed scope. Guest removal relocates its fleet to hyperspace first and defers while a native interaction or jump transition owns the affected state. Optional bridge `encounters {"lifetime":true}` exposes Host visit ages/timestamps, distances, readiness/holds and saved Guest inputs without advancing the script or refreshing visits. Guest reports lifetime unavailable; the default query stays unchanged.

Encounter points remain transient probes around the local Host fleet, generated by unseeded `HyperspaceAbyssPluginImpl.random`. The Guest's `EncounterManager` remains suppressed, so a solo Guest does not trigger new abyssal EPEC encounters. M3 now replicates Host-generated free-standing lights through its separate adapter below. Other creator types remain Host-only; their ordinary spawned fleets still use NPC replication. Guest-proximity triggering remains unbuilt.

### Abyssal lights

M3 captures resolved native `AbyssalLightParams` and positions directly from exact `AbyssalLightEntityPlugin` entities in hyperspace. It leaves native light EPEC generation unchanged, including NORMAL/PAIR/CLUSTER/LARGE shapes and their global RNG draws. The complete `LIGHT_SET` validates before application; failed construction defers removals and legacy cleanup until a complete manifest succeeds. Guest retries at bounded intervals, and same-session sequence floors reject stale sets. Guest native lifetime/depth cleanup is held, and Host refreshes remaining lifetime every five seconds. Custom light subclasses and lights outside hyperspace are outside this path.

Host authorizes the first valid PULSE, SENSOR_BURST or DWELLER request using the authenticated actor's location and native trigger range. Its result carries that actor's resolved bonus/topography points. Only the consuming player's native helper applies rewards; Guest pulse or burst never grants Host the effect. Native Sensor Burst retains its creator-timeout reset. Saved primitive String state retains requests, committed outcomes, tombstones and successful reward ids. An uncertain marker is saved before a native grant; if reward application throws or its final commit fails, the marker survives and automatic repetition is refused. Recover the checkpoint or inspect that recorded operation before proceeding; retries must not guess whether a partial native grant happened. Unknown, dead or unplaced actors stay retryable before any new result is committed; cached results retain their original decisions.

Native light hooks catch failures, skip the affected native action and log once per hook boundary. Host pending-request replay isolates each failure so an uncertain grant cannot block publication of unrelated lights. Manifest-only absence fades/removes a replica without creating consumption history. Genuine pending/result/applied/uncertain guards remain durable; legacy rows are retained because their origin cannot safely be reconstructed. The old aggregate history threshold is removed, while wire sizes, pending queues and structural checks remain bounded. Read-only claim checks use cached parsed state; only mutation copies the ledger.

Automatic Dweller dialogs wait for an accepted nonce-correlated shared claim before opening. Manual light dialogs use the same token protocol; native Dweller fleet creation waits in a transient script until acceptance. Closing/changing the dialog, light expiry or a player/sector/session-adapter change cancels that deferred action. Native local temporary Dweller fights use the existing battle bridge and a validated fleet marker, with NPC publishing excluded and Guest cleanup exempted. Leaving the small initial dialog preserves the light; battle consumes it. Pending consumption blocks another fight until Host responds. The leave path calls native temporary-fleet removal. Both actors' consumed-exit claim continuity/cleanup have bounded acceptance; generation/race/cancellation paths remain separate.

A new shared-light claim is rejected when Host already sees that light expired or consumed; the existing encounter holder keeps its claim while native combat consumes the light. If a manually requested Dweller action has no live session adapter, its dialog retains Leave and no fleet is created.

A new DWELLER consumption cannot override another actor's shared interaction claim. Host replays an already committed result before testing the current claim holder, preserving the original first-wins decision across reconnect and delayed acknowledgements.

Writing the uncertain marker, calling the native grant and writing the applied guard normally run synchronously. Opt-in `CoopLightGrantFault` interrupts one existing Guest PULSE or SENSOR_BURST after the real grant returns, before final bookkeeping. Its transient World/Sector/actor/request/light/action arm requires diagnostics, the configured bridge and a paused active Guest session; it consumes before one exception and disarms on context change, mismatch or diagnostics disable. Disarm never clears an uncertain marker. This probe establishes a controlled post-grant boundary, not every possible partial native failure.

`lights.lightClaims` and `screen.lightInteraction.claimState` expose current manual/preclaim tokens and bounded actual ACCEPT/REJECT observations. Guest inbound `matched` compares the received token with its current generation; Host outbound recording does not prove Guest application. `deferredActions` is a cached primitive journal of queued tokens, context identities, cancellation and action call/return counters. Reads never invoke the permission gate or renew claims. Exact selected-light scans are independent of the general census cap.

Host action `lightmessagehold` holds one actual accepted claim reply or `LIGHT_REQUEST`, suppressing only retries of its latched token/request. Arm/release require diagnostics, the configured bridge and a paused active Host session. Lifetime is 1–600 real seconds from arm, default 30. Timeout drops the copy; connection/session/sector/handler changes invalidate it. Release uses the original envelope through ordinary send/dispatch, with no fabricated payload, sequence or forced delivery across contexts. A receipt proves dispatch/enqueue only. Drop does not edit ledgers or cancel gameplay retries.

Native `BaseLocation.removeEntity` removes collection membership without clearing the entity's containing-location reference or setting it expired. A native temporary Dweller fleet can also be unregistered in both the fleet and entity collections before Leave. Neither false-to-false census membership nor a retained containing location proves whether cleanup ran. Read-only `screen.lightInteraction` therefore separates actual cleanup-hook/removeEntity calls and normal returns from current membership, alive/expired flags and locations. It also reads the production canonical claim holder and current/queued native targets. Up to 16 transient traces use weak fleet/origin references; they do not retain fleets or enter saves and clear on adapter replacement/reset. Getter failures are reported per field. Combat can prevent Guest-local bridge reads; sampled Host authority and later native endpoints cannot be described as continuous Guest-local combat observation.

Closing a canonical light interaction releases that actor's local gate; a later interaction must obtain a fresh accepted token. Guest clears its holder before RELEASE reaches Host. A native bridge pause uses the ordinary coordinator intent and does not independently hold the game paused after native Leave restores unpaused state.

New rejected light results have a separate 1,024-entry admission limit. Cached replies and accepted consumption remain available at that limit; older saved rejection histories remain readable. Genuine reward and uncertainty guards are retained rather than evicted.

Visual phase, flicker and sound timing remain local. A Host pulse expands its light locally, while the non-consuming Guest receives manifest absence and uses a generic fade. This difference is cosmetic.

`lights.actorBonus` reads raw native burn/sensor travel reserves without creating scripts and is excluded from strict shared-light equality. Rewards settle over unpaused frames; movement and leaving actual abyssal depth change those reserves.

M3 is accepted within its agreed bounded native scope. Late accepted replies after expiry or session replacement, isolated owner/handler replacement and direct private-map retirement remain deferred and unpassed. The same queued second-fight observation across reconnect, simultaneous first-claim fairness, complete combat-inventory conservation and every partial native grant are not established. The [M3 native report](P26_M3_NATIVE_ACCEPTANCE_2026-10-20.md) preserves the successful, failed and inconclusive cases; [the MCP report](P26_M3_MCP_ACCEPTANCE_2026-10-18.md) has its separate scope.

### Guest sensor ghosts use a restricted cosmetic subset

M5 replaces Guest's native `SensorGhostManager` with transient `CoopSensorGhostManager`, allowing exactly Charger, NoGhost, Ziggurat and AbyssalDrifter. The pinned Ziggurat behavior emits motes and moves its ghost without writing story state. Native cooldowns remain; NoGhost frequency uses only the local allowlist instead of invoking the global creator list. Encounter/fleet, storm-writing and slipstream-related ghost types remain Host-only. Host ghosts remain native and are not mirrored.

The replacement's `$ghostManager` cache handle is detached before saving and rebound after success or failure. The manager, RNG and cooldown state are transient; cosmetic activity restarts after load. Native ghost entities carry the primitive `coop_cosmetic_ghost` tag, allowing stale local entities to be cleaned in every role without removing Host's unrelated native ghosts. The suppressor preserves a cached replacement only while it belongs to the current sector and is registered as a transient script. M5 native save/load cleanup passes within the dated MCP report; visual acceptance remains open.

### Trade consequences run only on the engine that made the trade

Smuggling suspicion, the odds a patrol scans you, learning a blueprint from a sale, and the price impact of a large trade all run on the trading player's engine against that player's cargo and rep. Since Phase 32 the black market and military submarket contents are shared, but the consequences are not: two players at the same black market can read different suspicion strings. The cargo moves; the consequences do not.

## Markets and the bar

### Shop listings diverge between opens

Ship and weapon stock on the open, black and military submarkets is rolled from unseeded item RNG on each engine. Snapshot-on-open is the whole convergence mechanism: the host answers a dock with one `MARKET_SNAPSHOT` per shared submarket and the partner's shelf is replaced with the host's. Between opens the two drift again.

One extra source of drift: `OpenMarketPlugin.writeReplace` clears ship and weapon stock at serialization time when `okToUpdateShipsAndWeapons()` says the last roll is over 30 days old. That reads `sinceLastCargoUpdate`, a frame-dt accumulator on `BaseSubmarketPlugin`, not a campaign-clock timestamp, so clock reconciliation does not touch it; host and guest save at different moments with different accumulated play time, and a market neither has docked at recently can change across a save/load with no player action. The reroll seed is `getMonth() * 170000`, which reconciliation does keep aligned. Docking fixes both.

### Mercenary level is rolled before the snapshot

`OfficerManagerEvent.createOfficer` draws a mercenary's level with `Misc.random.nextInt(maxLevel + 1 - minLevel)` and the officer-vs-merc bump with `(float) Math.random() > 0.75f` (`OfficerManagerEvent.java:378,388`). Both clients roll independently. The host's pool rides the `MARKET_SNAPSHOT` as one stock line per person and the guest strips its own pool and rebuilds the host's through `OfficerManagerEvent.addAvailable`/`addAvailableAdmin`, so the divergence is visible only between the guest's market screen opening and the host's reply arriving, and only in the comm directory. Not worth a suppressor: `OfficerManagerEvent` also runs the timeout pruning that keeps stale offers from accumulating.

### Bar pool: what is replicated and what is not

Offer selection runs through a `WeightedRandomPicker` with a null `Random`, which falls back to `Math.random()`, so equal `BarEventManager.seed` values never produce equal offers. The host's `PortsideBarData` pool is therefore captured in order and pushed on change (`MISSION_POOL_SNAPSHOT`: each offer's id, class name, content seed and `shownAt` pin, plus the host's `BarEventManager` seed). The guest rebuilds the replicable part of its own pool from that list and has its `BarEventManager` script registration removed. Five things this does not give you:

**Offer numbers scale off the local fleet (user-accepted).** The wire carries the seed an offer regenerates from, not the numbers. `DeliveryBarEvent` and its siblings size quantity and payment against the local player's cargo capacity and the local market's supply price inside `regen(market)`, so two players see the same offer from the same person for the same commodity with different tonnage and credits. Pinning the numbers would mean capturing every derived field per offer type or forking each event class.

**Rumor offers stay locally generated and can shift the shown subset.** `PirateBaseRumorBarEvent` and `LuddicPathBaseBarEvent` hold a live `PirateBaseIntel`/`LuddicPathBaseIntel` reference that `shouldRemoveEvent()` reads, so the capture skips them and the guest makes its own from the replicated base intel. Both are `isAlwaysShow()`, so both players see their local one. The cost: `BarCMD.showOptions` runs `Collections.shuffle(events, random)` over the whole pool, and the permutation depends on list size and the random alone, so a rumor event at a different index on each client shifts every other offer's position and the two bars can show different picks from an identical pool. With no rumor events live, the normal early-campaign state, the picks match.

**Injected offers never expire on the guest.** `BarEventManager.advance` is what ages `active` and drops timed-out offers, and it is what the suppressor stops. Injected events are also kept out of `barEventCreators` because `advance`'s orphan sweep deletes anything there that is not in `active`. The host's next snapshot removes them instead: when an offer expires or is accepted host-side it leaves the host pool, the pool signature changes, and the guest's rebuild drops it. An offer the guest accepts stays on the host's copy until its own timer runs out.

**Acceptance is detected by disappearance, not by a listener.** The engine fires no "mission accepted" event; every acceptance path funnels through `BarEventManager.notifyWasInteractedWith(event)`, which removes the offer from `PortsideBarData`. `CoopBarAcceptanceWatcher` polls the local pool every 2 s and treats an offer that was present last poll and is gone now as accepted, raising the first-come claim (`MISSION_CLAIM_REQUEST`), with `BarEventManager.getCreatorFor(event)` on the retained reference as the discriminator between an acceptance and an expiry. Two readings it cannot make: accept-then-expire inside one poll interval reads as expiry, and a poll that lands after the manager's orphan sweep sees the offer gone with no creator and reads it as expiry. `CoopInteractionGate` claims are keyed by entity id, so two players at the same market already serialize on the market entity, bar screen included, and `visibleEntriesFor` keeps any recorded claim out of the injected set.

**Contacts, contact-board missions and person bounties stay per-player (user-accepted).** Only bar events ride the pool. Contact lists, `BaseMissionHub` missions and `PersonBountyManager` are untouched, and `PersonBountyManager` is one of the scripts the Phase 9 suppressor removes guest-side, so a guest has no person bounties in v1.

### System bounties are posted per engine (planned fix: Phase 34)

`SystemBountyManager` (`CoreLifecyclePluginImpl.java:722`, a `BaseEventManager` sector script) spawns no fleets, only `SystemBountyIntel` entries, so the Phase 13 spawner filter never caught it. Each engine posts its own system bounties from its own rolls, and `SystemBountyIntel.reportBattleOccurred` pays the local player from the local intel for local kills. The guest is paid by its own game for bounties the host never saw and sees none of the host's. Phase 34 replicates the host's set and suppresses the guest's manager; person bounties are the other half of that phase.

## Storage and shared submarkets

Storage, the black market and the military submarket became host-canonical on 2026-09-05, on the same snapshot-on-open and guest-delta path the open market uses.

### One unlock, two monthly fees

Either player's 5000 credits opens a market's storage for both, and after that each engine bills its own monthly storage fee against the same contents. The alternative, billing one player for a locker both use, was worse.

### The guest holds the host's commission and none of what it pays

The host's commission faction is mirrored to the guest as the `$fcm_faction` memory key, which is the one thing the military submarket reads to decide whether a commission-gated item is buyable. The salary, the commission bounties and the `FactionCommissionIntel` entry stay on the host, because instantiating the intel on the guest would run a second salary and a second termination. The guest cannot sign or resign a commission of its own: `cmsn_askForCommissionOpt` and `cmsn_resignCommissionOpt` are replaced in `rules.csv` with `!$global.coopIsGuest` appended (the mirrored key otherwise makes vanilla offer the guest the chance to resign the host's commission).

### Size limits

- There is no chunking on `MARKET_SNAPSHOT`. A submarket whose encoded stock passes the 1 MB frame cap is skipped; the host player gets a feed line naming the submarket, the market and the size in KB, and the partner keeps whatever it had until the locker shrinks. A warning fires at 256 KB. It takes thousands of hulls to get there.
- Module nesting is captured to a depth of four. Capture warns and stops there; decoding a deeper blob throws. The cap exists so a mod that makes a module cycle costs a warning rather than the campaign thread.

### Hull capture and rebuild residues

- A stored hull the host cannot capture in full is listed degraded: the partner sees a pristine hull of the right variant with the right CR and hull damage, missing the D-mods, s-mods, weapons and weapon groups on their side only. Log line: `Coop stored hull member=... could not be captured in full`. The depositor's own copy is untouched.
- A stored ship the receiver cannot rebuild comes back as its base variant with the sender's CR and hull fraction, losing the refit, D-mods and custom name. A *shop* listing that fails the same rebuild is skipped instead, because a wrong price is worse than a missing line.
- A withdrawal whose hull id the host cannot find is a no-op with a warning; the guest's view is corrected by the next snapshot.
- An s-modded built-in hull mod gains a `permaMods` entry on the rebuilt copy (built-ins are not in `permaMods` on a stock variant). Stable after one cycle, changes nothing in play, shows up in a field-by-field diff.
- Only a module hanging directly off the member carries its hull damage: the per-module hull fraction is read off the member's status index, which vanilla populates one level deep. Reachable only with a mod that nests modules deeper than vanilla.
- When the receiving engine cannot resolve a weapon in a group, that slot is dropped; an empty group stays as a placeholder so the surviving groups keep their numbers, and if no group survives the receiver autogenerates them the way the refit screen does. A warning names the member.
- Officers do not travel with a stored ship. Vanilla removes the officer when the player stores a ship, so nothing is lost; the officer stays in the depositor's fleet.

### Docking and materialisation details

- A market whose only shared submarket is a locked locker opens on the 5 s timeout rather than on the reply: the guest's sync gate arms on the dock and the host finds nothing to snapshot. Same for a hidden base the guest has paired but the host has since lost. Looks like a slow dock.
- Capturing storage calls `getCargo()`, which creates the submarket's cargo object when it does not exist, so on the host an unlocked market the host never used gets an empty locker object. Invisible in play.
- Hidden-base (pirate, Luddic Path) markets have engine-minted ids, so they are paired through a `hostMarketId <-> localMarketId` table (`CoopMarketIds`, written only by `CoopBaseAuthority`, identity for every other market); once paired, stock and transactions are shared, and guest traffic for a base not yet paired is held until it is. The base's name and orbit still differ per engine because each engine mints those itself, and a base carries only `open_market` and `black_market`, so the storage code never runs there.
- The host resolves every market id before sending its unlock baseline, so a destroyed base or abandoned colony is pruned from what the peer receives. The `coop.storageUnlocked:<marketId>` key stays in sector persistent data on purpose: a market rebuilt at the same id keeps its unlock instead of charging 5000 credits again.

### Credits

The engine wallet is a `float`, so above 2^24 credits a small transfer can land a credit or two off. That is vanilla arithmetic. Gifts are counted nowhere in the session stats.

A gift stays pending until the recipient pays it and acknowledges it. A refused wallet write, including the wipe/respawn window without a player fleet, is left unacknowledged so the sender can replay it after a resume. Terminal transport discards refund the sender through that transfer's originating sector, including when loading another save replaces the current sector. There is still no escrow: if the recipient paid a gift but its acknowledgement was lost and the session ends before a resume delivers the acknowledgement, the sender's refund can duplicate the money. That is the accepted refund tradeoff.

### For the runbooks

Ship ids in the Phase 30 bridge market dump are origin-namespaced (`c_<playerId>_<memberId>`), so a grep for a bare member id finds nothing.

## Exploration and world state

### Gate scanning

The "Scan the Gate" option is gated by rules.csv on `$global.canScanGates` (`gateOpenDialogCanScan1`, `gateScanOpt`), a sector-memory flag only the host's Galatia questline sets. It rides the `GATE_ACTIVATED` payload alongside `$gatesActive` and `$playerCanUseGates`, and the poll that produces that payload runs on both roles, so a guest can scan and both players get the gate. Residues:

- The three globals repeat on every gate record, so a flip in any of them re-reports every gate in the sector on the next poll. A dozen-odd deltas, a handful of times per campaign; it is what makes each packet self-contained.
- `$numGatesScanned` is derived, not synced: whichever client applies a peer's scan calls vanilla's `GateEntityPlugin.addGateScanned()`. A client that never hears about a scan (gate scanned while it was disconnected, never re-reported) counts one low, which matters only as a rules condition inside the Galatia questline.
- A guest that rejoins from a save where gates were already scanned reports each of them upward once on its seeding poll. The host applies them as no-ops.

### Stable-location construction

`Objectives.build` creates the makeshift relay, buoy or array with `addCustomEntity(null, ...)`, so the engine mints its id per client; the same holds for the stable location `Objectives.salvage` puts back on disassembly. Both ride a `SPAWN` world-delta carrying a coop-assigned id, the spec, the faction, the orbit and the id of the stable location the build consumed.

- The consumed stable location is removed twice on the receiving client (once by the `SPAWN` apply, once by the `CONSUME` the originator's watcher emits), and the peer's own removal reports a `CONSUME` back. All three are idempotent and the ledger absorbs them.
- The orbit rides the wire rather than being copied off the consumed stable location, so the two deltas are order-independent. If the orbit focus does not resolve on the peer, the entity materializes at the fixed position that rode along and does not orbit.
- Only the entity is replicated, not the interaction. Build costs come out of the acting player's cargo, and the reputation hit for disassembling somebody else's objective is charged to the acting client alone.
- The Phase 6b world fingerprint covers markets only, so neither half of this moves it.

### Survey levels and ruins

`MarketAPI.SurveyLevel` and the `$ruinsExplored` market-memory flag replicate on the both-sides skeleton poll as `WORLD_DELTA(SURVEY)` and `WORLD_DELTA(RUINS_EXPLORED)`, apply is max-wins on the level's ordinal. What does not replicate is everything around the level.

**A system can be remote-surveyed twice.** `RemoteSurveyAbility` latches its once-per-system flag into the star system's own memory (`$core_didRemoteSurveyInSystem`, `RemoteSurveyAbility.java:21,104`) and `findBestPlanet` refuses to run again while the key is present (line 131). The key is not on the wire, so each player gets one sweep per system. Left that way on purpose: the ability pins fleetwide max burn to zero while it charges (line 89), and the planet it would pick is already PRELIMINARY from the first player's sweep, so replicating the flag would only take the ability away from whoever activates second. The acting player keeps the `RemoteSurveyDataForPlanetIntel` entry (line 101); the other gets the level without it.

**Survey data goes to whoever ran the survey.** Completing a planet survey puts one `survey_data_1` through `survey_data_5` unit in the surveying fleet's cargo (`SurveyPluginImpl.getSurveyDataType`, lines 157 to 183). The peer's planet reaches FULL through the delta, and a FULL planet is not offered the survey option again, so the peer never collects a unit. Same rule as salvage: one player loots, the world state is shared.

**A guest's survey mission pays out when the host surveys.** `SurveyPlanetMissionIntel.advanceMission` polls the target every frame and calls `reportPlayerSurveyedPlanet` the moment its market reads FULL (`SurveyPlanetMissionIntel.java:141-143`), without asking who surveyed it. Two players holding the same contract from different bar offers both get paid for one survey. The same already happens for a mission whose target the host decivilizes or whose objective the host captures.

**Either player entering a system reveals its planets on both maps.** `CoreScript.markSystemAsEntered` bumps every planet in a newly entered system from NONE to SEEN, and the poll replicates SEEN like any other level (the system-map display reads the minimum system survey level, and filtering SEEN out would leave the two maps visibly different). One player's travels light up planet markers on the partner's map. Belongs in the "what's different in co-op" player doc.

### An orphan mirror cargo pod can outlive the pod it copies

Mirror pods are created with `setNeverExpire(true)` so the creating client is the only owner of the decay timer. When the original expires while nobody is in that location, nothing generates the `WORLD_DELTA(CONSUME)` that would remove the mirror, so the partner keeps a pod that no longer exists on the authoritative side and can still loot it. The alternative, each client running its own timer, deleted live pods out from under the player who dropped them.

### The guest's `PirateBaseManager` start date restarts on every guest load

`CoopNpcFleetSuppressor.removeSpawnerScripts` takes `PirateBaseManager` out of `sector.getScripts()`, so a guest save no longer carries it. On the next load `CoreLifecyclePluginImpl` sees `!sector.hasScript(PirateBaseManager.class)` and constructs a fresh one, whose constructor sets `start = clock.getTimestamp()` and overwrites the `$core_pirateBaseManager` handle `MANAGER_HANDLES` preserves as a data holder. `getDaysSinceStart()` then reads about 0 on the guest after a reload while the host's reads the real campaign age. It feeds `Tuning.getDaysSinceStart()` and a few locally constructed bar missions (`SurplusShipHull` cycles, `CustomProductionContract`), so those parameters differ between clients and reset on every guest load. The fix would be writing a private field on a vanilla manager after construction on every load, which is more surface than the drift is worth.

## NPC mirrors and patrol encounters

### Battle pull-in asks the fleet AI, so an ally joins only against a side it is hostile to

`FleetInteractionDialogPluginImpl.pullInNearbyFleets` does not simply add every nearby fleet to the battle. It filters on `fleet.getAI().wantsToJoin(battle, true)`, and a player-faction fleet under AI control wants nothing from a fight against someone it is not hostile to. Measured on two clients 2026-09-20: with the partner's mirror 330 su from an independent Smuggler the host was attacking, the mirror joined on the player's side (`mirrorSide=ONE mirrorSideIsPlayerSide=true`); with the mirror sitting on top of a neutral independent Prospector, the same dialog did not list it. There is no flag for "join anyway" short of calling `battle.join` directly, which Phase 33 decided against because it would put a player's fleet into a fight vanilla would never have offered. Consequence for the player: attacking a neutral with the ally toggle on is still a solo fight, and the absence of the ally in the dialog is the engine agreeing with itself, not a failed join.

### A mirror's member state is written per snapshot, so battle results must be frozen out

`CoopFleetMirror.updateMemberState` writes every member's hull fraction and CR from the owner's snapshot on every apply, several times a second. The engine writes its own numbers onto the mirror when a battle ends. The snapshot wins, within a frame: measured 2026-09-20, the post-battle roster of a mirror that had just fought for two minutes matched its pre-battle roster to three decimals, CR included. Destroyed ships are a different case and survive by accident: `updateMemberState` returns early on a roster size mismatch and the roster itself is only rebuilt when the owner's `fleetHash` changes, so a gutted mirror stays gutted until the owner's roster moves. Anything reading a battle's effect off a mirror therefore has to stop the per-snapshot member-state write from the moment `mirrorFleet.getBattle()` goes non-null until it has read the roster, not merely stop the roster rebuild.

### Mirrors of inflated fleets carry d-mods but not the autofit loadout

When a player fleet comes near an NPC fleet the engine inflates it: `DefaultFleetInflater.inflate` autofits every ship onto a runtime variant named from the fleet id and member index, which exists in no other engine. The host therefore streams the stock variant the inflater autofit *from* (`setOriginalVariant`) plus the d-mod hullmod ids per member (`CoopShipMods`), and the guest clones the stock variant, applies the d-mods and runs `DModManager`'s damaged-hull swap. Weapon slots and fighter bays are not captured for NPC mirrors, so a scavenged loadout mirrors as the stock one. CR and hull fraction are replicated per member and battle outcomes are host-authoritative, so this is a sizing-up error only.

### Customs pursuit of the guest reads below vanilla

Vanilla's inspection pursuit of a dark fleet is hardcoded player-only, so `CoopNpcThreatWatcher` drives the patrol at the guest's mirror with a re-issued `INTERCEPT` assignment (`CUSTOMS_PURSUIT_ASSIGNMENT_DAYS`) on a 250 ms scan instead of the engine's per-tactical-interval `setMoveDestination` steering: coarser turn-in, no speed matching, no sensor bursts or hail posturing. All four scenarios pass (chase-from-detection, outrun and give up, transponder-on stand-down, catch-and-hail; verified 2026-08-19). Improving it means either shorter assignment slices at the vanilla tactical interval or a fork of `TacticalModule`'s inspection clauses.

### Synthesizing a patrol dialog against a mirror fleet

The plan's original "customs inspection" rules (`rules.csv:2749-2854`, keyed off `$doingCustomsInspection`) are dead: nothing sets that key, and the rulecmds they call (`CustomsInspectionGenerateResult` and siblings) are absent from the 0.98a API source. Two live paths replaced it, both `BeginFleetEncounter` rules on the patrol fleet's own memory, both ending in the `CargoScan` rulecmd:

- **Transponder-off stop**: `tOffPatrolBegin` (`rules.csv:3395`), conditions `CaresAboutTransponder`, `!$tOff_didAlready`, `!$isHostile`, `!$faction.c:allowsTransponderOffTrade`, `!$sourceMarket.mc:free_market`, `$isPatrol`, `$sawPlayerTransponderOff`. `CaresAboutTransponder` reduces to `memory.getBoolean("$cfai_makeAggressive_tOff")` and returns false early if `$patrolAllowTOff` is set. Continuation `tOffPatrolOpenComm` applies `AdjustRep $faction.id TRANSPONDER_OFF`, then `tOffCargoScan` runs `CargoScan`. This is the branch that carries the running-dark confrontation and its standing penalty.
- **Smuggling scan**: `cargoScanInitial` (`rules.csv:3551`), conditions `!$cargoScan_didAlready`, `!$isHostile`, `$pursuePlayer_smugglingScan`. `SmugglingScanScript` sets that flag through `Misc.setFlagWithReason(mem, MEMORY_KEY_PURSUE_PLAYER, "smugglingScan", ...)`. Fewest preconditions, so it is the fallback.

Memory scope matters. `RuleBasedInteractionDialogPluginImpl.updateMemory()` builds a map of named scopes rather than merging: `$foo` resolves against `LOCAL`, `$prefix.foo` against `memoryMap.get(prefix)`. `BeginFleetEncounter` fires before any person is active, so trigger conditions read the fleet's memory bare; the commander becomes the active person immediately before `OpenCommLink`, at which point `LOCAL` is the person's memory and `ENTITY` is the fleet's. A mirror with a null commander opens the encounter and then silently fails every comm-stage condition (`$entity.transponderOffConv` and friends) because `ENTITY` is not in the map. `CoopFleetMirror.ensureNpcFleet` calls `createEmptyFleet(factionId, label, true)`, and the third argument is `withCommander`.

Preconditions that break the path without throwing:

| Precondition | Consequence when unmet | Source |
| --- | --- | --- |
| `$sourceMarket` set to a real market id | `CargoScan` crashes | `CargoScan.java:103-110` dereferences `Misc.getSourceMarket(other).getMemory()` before null-checking |
| mirror commander non-null | all `OpenCommLink` conditions fail silently | `RuleBasedInteractionDialogPluginImpl.java:137-156` |
| mirror faction is not the player faction | option panel gets "Leave" only | `FleetInteractionDialogPluginImpl.java:2545-2549` (unless `$isSmuggler` is set) |
| mirror hostile state | `$isHostile` is recomputed on every `getMemory()` and cannot be pre-set | `CoreCampaignPluginImpl.updateEntityFacts` |
| `$sourceMarket` market lacks `free_market` | `!$sourceMarket.mc:free_market` fails on the transponder branch | `Conditions.FREE_PORT` |
| mirror has no `Tags.STATION` / `Tags.HAS_INTERACTION_DIALOG` / market | picker returns `RuleBasedInteractionDialogPluginImpl` instead of the fleet plugin, losing the encounter machinery | `CoreCampaignPluginImpl.pickInteractionDialogPlugin`, lines 86-111 |

`CargoScan` reads `Global.getSector().getPlayerFleet()` for the cargo it scans and judges legality against `other.getFaction()`, which against a local mirror is the wanted behaviour: the guest's own cargo, checked against the patrol's faction. Entry point: `CampaignUIAPI.showInteractionDialog(SectorEntityToken)` (the one-argument form) runs the plugin picker, which lands on `FleetInteractionDialogPluginImpl` for a `CampaignFleetAPI` target.

## Abilities

### A guest distress call retains the mirror fleet in the host save

When the guest activates `distress_call`, the host runs the vanilla plugin on the guest's mirror fleet (`CoopAbilityEffectApplier`). `DistressCallAbility.activate()` calls `addResponseScript`, which adds an anonymous `DelayedActionScript` (`DistressCallAbility.java:194,220`) holding an implicit reference to `DistressCallAbility.this`, which holds the mirror through `getFleet()`. Ten to twenty days later the script adds a route (`RouteManager.addRoute("dca_distress_call", ..., DistressCallAbility.this, data)`) whose `RouteData` holds the same plugin as its spawner. Both serialize into the host save.

The route half is cleanable through public API (`getRoutesForSource`, `RouteData.getSpawner()`, `removeRoute`) but usually does not exist yet when the mirror is torn down at session end. The script half is not removable: telling a guest-spawned `DelayedActionScript` from the host's own needs the anonymous class's captured outer reference, which needs `java.lang.reflect`; matching on the synthetic class name (`DistressCallAbility$2`) would cancel the host player's pending responses too.

Accepted because the reference is inert: neither `DelayedActionScript.doAction` nor `DistressCallAbility.spawnFleet` calls `getFleet()`; both read `Global.getSector().getPlayerFleet()` and the route's `custom` payload (lines 203, 324). The cost is a dead `CampaignFleetAPI` in the host save graph until the script fires and its route expires. Second consequence: because `spawnFleet` positions the response relative to `getPlayerFleet()`, a guest-triggered distress response arrives near the host. The jump points it routes through are the guest's (captured in `DistressResponseData` at activation), so it reaches the right system; only the hyperspace approach is anchored wrong.

### Interdiction pulse: the standing hit is charged by the guest's own pulse

On the guest the pulsing fleet is the player fleet, so `InterdictionPulseAbility.applyEffect` runs its `INTERDICTED` adjustment locally at pulse time and `onPlayerReputationChange` forwards it to the host as a `GUEST_REP_DELTA`. On the host, `CoopAbilityEffectApplier` runs the vanilla pulse on the mirror for the victims' benefit, and vanilla's own `INTERDICTED` charge is gated on `fleet.isPlayerFleet()` (`InterdictionPulseAbility.java:293`), which the mirror is not, so it charges nothing; the mod does not add a charge of its own (doing so charged every victim twice). The radius and duration the host uses come from the mirror's pinned `sensorRangeMod` aggregates (`CoopSensorSync.Profile`), so they match the guest's real values.

The residue is an undercharge: the guest's pulse only sees fleets the guest's client knows about, so a fleet inside the host's pulse radius that the guest never mirrored costs the guest nothing, and the victim set is gated by the guest's transponder and detection state rather than the host's. Undercharging by a fleet the guest could not see beats double-charging every fleet it could.

## Colonies

### The guest has no hostile-activity meter

`HostileActivityManager` is in the guest suppression set, and the session-start pass ends any `HostileActivityEventIntel` the save holds, removes it and unsets `$hae_ref`. Every reader of `HostileActivityEventIntel.get()` in the pristine source tolerates null. The guest therefore has no meter and no `HOSTILE_ACTIVITY` colony condition; the mirrored `CoopExpeditionWarningIntel` entry, scanned off the host's live intel manager and reconciled as a set, is its only inbound-attack signal. The host is untouched.

### Construction progress drifts until an industry finishes

`COLONY_MGMT` replicates the construction queue, not build progress. Vanilla's build button only appends to `market.getConstructionQueue()` and each engine's own `Market.advance` drains it through `BaseIndustry.buildNextInQueue`, so the two engines start the same build at slightly different moments and run their own timers. Reading true progress across the wire is not cheap: `Industry.getBuildOrUpgradeProgress()` reads `0` whenever the industry is disrupted (`BaseIndustry.java:491-498`), the absolute-days field needs a `BaseIndustry` cast, and `getBuildTime()` returns the spec value rather than the field during an upgrade.

It self-heals with a bound: the first client to finish reports the industry finished and the applier forces the lagging mirror to `finishBuildingOrUpgrading()`. The drift is never larger than the gap between the two starts. The client that finishes second may see its "construction complete" message a moment early.

### Commodity fulfillment and shortage markers can differ between clients

Observed live 2026-09-01: the same shared colony showed different demand-met and deficit markers on the two clients. The colony is in sync; the economy around it is not. Each engine runs its own `EconomyAPI` and solves supply for every market in the sector on its own iteration schedule, so fulfillment is a derived value. NPC market stockpiles and production are each engine's own simulation, so the inputs differ. `COLONY_MGMT` replicates industries and the queue, Phase 12 replicates market contents on open; neither replicates the sector-wide supply solve. Same root as the income drift seen that session (host 1456 vs guest 1663 in a month where the two colonies were not yet producing the same thing; the next month matched exactly).

The host is canonical. Worth revisiting only if a shortage sticks on one side long enough to feed the stability penalty, which would make the two colonies grow apart in a way the industry/queue channel would not catch.

### The colony editor is claimed whole

The colony screen reached from the command tab (`CoreUITabId.OUTPOSTS`) docks nothing and fires no market callback, so `CoopInteractionGate`, which keys claims on the entity a dialog opened, had nothing to key on. No engine call reports which colony that tab shows and none closes the core UI, so the claim is taken for the synthetic entity id `coop:colony-management`: while either player has the tab open, the other sees "Remote player is interacting: colony management" and is bounced to the INTEL tab. The lockout is global (the second player cannot edit a different colony either) and the bounce is a tab switch, not a closed screen.

## Story content gated off the guest

`CoopStoryChainGate` publishes `$coopIsGuest` on sector memory from the `CoopModPlugin.beginGameSession()` prologue (set on a guest launch, unset on host or no-role). Nine vanilla `rules.csv` rows are replaced by id with `!$global.coopIsGuest` appended: `goToTheGABarEventOption`, `goToGA_barEvent`, `gaAddOptionMeetProvost`, `gaIntro2surveyOpen`, `gaDHOhookStart`, `gaDHOhookStartDev`, `gaDHOjustFoundArrayStart`, `hamatsu_PostShipRecoverySpecial`, `gaDevMenuOption`. Everything downstream of the Galatia Academy chain tests state only those roots can write. Tutorial-only entries are unreachable because the mod forces the tutorial skip. `CoopRulesFileTest` pins the gate on every root and the file's id uniqueness. The commission rows under Storage above use the same mechanism.

## Engine call costs (measured 2026-08-20)

Measured with `coop.util.CoopFrameProfiler` (`-Dcoop.debug.frameProfile=true`) after the `ORBIT_SNAPSHOT` apply was caught doing about 70 sector-wide `getEntityById` scans per second (67 to 82 ms single-frame stalls).

- `sector.getAllLocations()` allocates two fresh `ArrayList`s and copies about 130 systems per call. Hyperspace is already in the list; a `!contains(hyperspace)` guard pays a full scan for nothing.
- `location.getFleets()` is a live list with one `unmodifiableList` wrapper allocation per call.
- `sector.getEntityById()` is an id-map hit plus a `getAllEntities().contains()` validation, falling back to hyperspace and every system.
- `fleet.setNoEngaging(f)` allocates a new `Fader` per call; the shield expires about 1 s after the last call, so a 4 Hz re-assert is enough.
- `entity.getMemoryWithoutUpdate()` lazily allocates, and save-persists, a `Memory` for entities that lack one.
- `IntelManager.getIntel(Class)` is O(1), not a scan.
- The profiler cannot see combat-engine plugins (`CoopBattleStatusCombatPlugin.advance` attaches to every combat engine, refit sim and title screen included), vanilla listener dispatch, or the save hooks: all of those run outside the pump's `advance()`.

## Debug tooling

### The agent bridge serves four clients at a time

`-Dcoop.debug.bridge` opens a loopback socket that accepts up to `MAX_CLIENTS` (4) connections. The fifth is closed on connect and logged. Each client carries its own framing buffer, request queue and write queue, and the four-commands-per-frame dispatch budget is spent one request per client per pass, so a client sending a burst cannot starve another. The cap is real: every slot costs a 256 KB framing buffer for the life of the connection, and accept, read, dispatch and write all run on the campaign thread inside `advance()`. Four is sized for one MCP server plus a helper or two.
