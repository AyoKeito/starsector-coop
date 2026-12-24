# Coop Mod Development

Run commands from PowerShell.

## Repository & Docs

This directory is the git repo (origin: `https://github.com/AyoKeito/starsector-coop`, **private**). The canonical project documents live in `docs/`:

- `docs/COOP_MP_IMPLEMENTATION_PLAN_V1.md` — the phased implementation plan (canonical; moved into the repo 2026-06-10 — pointer files remain at the old `K:\Starsector\` paths)
- `docs/COOP_MP_DESIGN.md` — the design document
- `docs/starsector-runtime-limitations.md` — engine/sandbox limits found during implementation

Git workflow: run git from this directory (running it from `K:\Starsector` fails — that is not a repo, which is why pre-2026-06-10 sessions deferred their commits). Commit after each plan phase with the message listed in that phase, then push:

```powershell
git -C K:\Starsector\mods\coop add .
git -C K:\Starsector\mods\coop commit -m "<message from the phase>"
git -C K:\Starsector\mods\coop push
```

Do not commit `jars/` or `build/` (gitignored), and never commit decompiled game sources (`tmp_ff_analysis` stays outside the repo).

## Runtime Notes

Read `docs/starsector-runtime-limitations.md` before changing campaign scripts, networking, dependencies, or save-visible state. It records the Starsector sandbox and save-serialization limits found during Phase 3 TCP testing.

## Save-Visible State

Everything the mod writes into the sector's persistent data is in the table below. It all survives in the host save; none of it is removed by the Phase 12b orphan sweep. The point of the list is that a later audit can tell mod state from dead state, and that a rename of any class named here has to bring an XStream alias with it.

| Key | Written by | Read by |
| --- | --- | --- |
| `coop.seedLong`, `coop.seedString`, `coop.sectorFingerprint`, `coop.campaignId` | `coop.seed.CoopSeedSync` | seed lock (Phase 6b) |
| `coop.localPlayerId` | `coop.seed.CoopSeedSync.storeLocalPlayerId`, on the first co-op launch of the save | `CoopSeedSync.currentLocalPlayerId`, so a relaunch keeps the same player id |
| `coop.guestFleetSnapshot` | `coop.save.CoopGuestSnapshotStore`, from `CoopModPlugin.beforeGameSave()` | **nothing — deliberately write-only** |
| `coop.sessionStats` | `coop.stats.CoopSessionStats.writeInto`, via `CoopSessionStatsStore` | `CoopNetPump.sessionStats()`, which is what makes the stats page survive a reload |
| `coop.options.<key>`, `coop.optionsPolicyVersion` | `coop.config.CoopOptionsPolicy.persist` (host only) | `CoopOptionsPolicy.ensureSeeded`, where a stored value beats the install default |

Two sector-memory flags ride alongside: `$coopStatsPinned` (`CoopSessionStatsIntel`) and `$coopOptionsPinned` (`CoopOptionsPage`) remember whether the player pinned those intel pages.

Shared floating hyperspace wrecks keep `$coopWreckId` (`wreck:<UUID>`) in native entity memory. Sector memory holds `$coopWreckConsumedIds`, a bounded JSON-array string of canonical tombstones on both clients. Those tombstones are written when native salvage starts fading or a tracked wreck disappears, before a later host upsert can recreate it. Guest reports survive reconnect and reload until a host manifest acknowledges absence; the saved tombstones remain. The wreck recipe, native pose and age serialize through the engine; `CoopWreckAuthority`, its queues and `CoopWreckBridge` role state remain transient. No saved fields are added to the native wreck forks. A Guest transmitter alarm records the primitive `$coopWreckTrapActivated` flag; the Host creates or redirects its native trap fleet toward that Guest.

Partial salvage state also needs synchronization when the wreck remains. Guest updates carry the expected Host revision and use compare-and-swap validation before the Host accepts changed recovery/special data. A stale revision must not overwrite a newer interaction. Pending outcomes persist as a sector-memory JSON string; entity memory stores the primitive baseline/revision and last accepted mutation identity. Transient send queues replay those durable outcomes after reconnect. Native timer expiry and reversible dialog previews do not become loot mutations. Both clients claim the canonical wreck id, including the simultaneous optimistic-open race.

Host trap activation writes `$coopWreckTrapAttempt` before native fleet side effects and `$coopWreckTrapApplied` after success. If an exception leaves the outcome uncertain, the mutation stays pending and automatic repeat activation stops; inspect the failure before retrying. An unavailable Guest presence is checked before native effects and can retry safely. This path and Host trap-fleet targeting are part of the live shared-wreck regression; the fade-only `wreckconsume` probe does not verify them.

Phase 26 stream replicas keep `$coopStreamId` (host terrain id) and `$coopStreamKind` (`SEASONAL`, `OTHER` or `TRAIL`) in each native terrain entity's memory. Controlled non-dynamic host and guest terrain also store the primitive `$coopStreamFadeOrigin`, `$coopStreamFadeTick`, `$coopStreamFadeCapture`, `$coopStreamFadePaused` and `$coopStreamFadeHyperspace` values. `CoopSlipstreamWorld` rebuilds transient fade controllers from those values before the first native advance after load. Geometry, params, faders and native surge scripts serialize through the engine; native classes retain their saved field layout. The authority, transport, rewind history and system-loader ownership registry remain transient.

M5 marks native Leviathan/Calf trails with primitive `$coopLeviathanTrail`; TRAIL replicas use the same stream identity tags. Native trail geometry/faders serialize through the engine. Guest cosmetics use the primitive entity tag `coop_cosmetic_ghost` for stale-entity cleanup. `CoopSensorGhostManager` remains a transient script; save hooks detach its `$ghostManager` cache before serialization and restore it after success or failure. No saved custom manager class, XStream alias or migration is added; cosmetic RNG/cooldowns restart on load.

M4 storm saves retain the native terrain, automaton and tracker class names, with saved primitive metadata: automaton `coopGeneration`; plugin `coopRevision`, `coopNextEpoch`, `coopCommitTimestamp`, `coopSnapshotTimestamp`, `coopGuestElapsedDays`; tracker `coopEpoch`, `coopTimeScale`. Native grids, interval/cursor and tracker fields keep their existing serialization hooks; co-op saves include tracker rows from both viewer windows, including rows outside the Host viewport. Old saves receive bounded defaults for the new fields. This M4-only forward-adoption exception does not change the general save/release policy or promise downgrade compatibility. The bridge, authority, transport, suppliers, coverage windows and DTO caches stay transient; no new saved mod class or alias is introduced. M4 native acceptance remains partial.

The read-only `storms` probe distinguishes accepted source advertisements, coverage windows, shared-stream OFF and private-surge OFF controls. Primitive counts, last accepted source/private-OFF geometry and the effective remote window reset with transport ownership; they do not enter saves. Counters advance after validation and native application succeeds. An accepted OFF count proves the control path ran, not that its footprint contained a cloud or changed a tracker. The restored Mar 28 surge tail covers 67 cloudless tiles, so that fixture cannot establish a weather mutation.

Phase 26 M2 keeps each encounter's original creation recipe and current exploration overlay as one primitive String in temporary-system memory (`CoopEncounterWorld.RECIPE_KEY`). The recipe retains the Host's effective generation seed, creator, point/branch inputs, original membership and resolved specials. `$coopEncId` identifies the system; each member stores its composite wire key in `$coopEncEntityId` while retaining its native engine id. `CoopEntityIds` resolves shared keys without sending native `LocationToken` centers through the engine's unsafe global lookup. Consumed members remain in the recipe as tombstones, so saved or reconnecting replicas cannot shift surviving ordinals. Guest hint edits are recovered from native saved flags against the last saved Host overlay; delivery uses reliable `WORLD_DELTA(ENCOUNTER_STATE)`.

`coop.campaign.CoopAbyssalDespawner` is a saved Host script, aliased as `coopAbyssalDespawner`. It stores the engine system reference and primitive Guest visit/position history, including a hold when the Guest ended a session inside. Its runtime readiness and reconnect hold are transient. The encounter authority, codecs, receiver lookups and `CoopEncounterReplayBridge` slot are transient; no encounter DTO or transport object belongs in a save. Pre-P26 systems without capture metadata keep their native despawner and are not replicated.

Each `ENC_SET` also carries a bounded current orbit batch per instance. It corrects fresh offscreen replicas to the Host phase after replay, remains available through creation retries, and does not change the saved creation recipe or steady manifest hash. Each instance's batch applies once per desired set, so a deferred old-system removal cannot rewind a newer periodic update. Ghost orbit entries carry exact position, velocity and facing after angle/geometry updates; ordinary entries retain their five-field encoding.

Native rules write `$visited` as String `"true"`/`"false"`; encounter capture normalizes these to the existing Boolean wire type without rewriting local memory. A true visit stays monotone. Black-hole completion shares `$abyssalBlackHoleReadingsRevisit` and clears the initial readings flag; stale overlays or reliable deltas cannot rearm the first-visit branch.

Use `encounters {"lifetime":true}` for Host despawner diagnostics: native visit ages/timestamps, player distances, readiness/reconnect holds and saved Guest inputs. Reading them does not advance the script, refresh visits or mutate saved state. Guest reports Host-owned lifetime unavailable. The default encounter query and comparison remain unchanged. NPC checks compare identity/roster, location and motion; canonical world orbit body/focus checks are separate because mirrors do not replay native NPC assignments or target ids.

Phase 26 remains **PARTIAL**. Task 0, M1, shared wrecks and M2 are complete. M3 native acceptance is complete within the agreed bounded release scope: earlier passes retain their build scope, and `2e2dc63` passes bounded battle/recovery/loot, canonical claim continuity and exact-object cleanup on both actors. Local combat-query gaps remain explicit; Guest's battle also has authoritative Host sampling through its local query gap. Committed consumption saved while fading survives native reload and finishes removal. Battle/fade checkpoint 96 preserves the Feb 19 pair with 15 Host/12 Guest ships at normal delay; later checkpoints have separate evidence below. Native pending-request reload passes on `47cdbc98dbcb`; the narrow post-native-grant uncertain Save/Load subcase passes on `8fd6b06` in 352 checks. Audit 28 adds a 181-check same-session native Leave/old-ACCEPT isolation PASS. Audit 55a on `ca1f5b2` adds 44 checks of same-session claim-pending reconnect and fresh permission. Audit 99 closes bounded automatic reserved-Guest-lease contention and native handoff in 744 checks. Audit 93 passes bounded pending re-engagement through acknowledgement/fading, with the separate case 78 reconnect proof; the same queued observation across reconnect remains unobserved. Late accepted replies after expiry or session replacement, isolated owner/handler replacement and private-map retirement are deferred, unpassed and non-blocking for M3. M4 passes 4,451 Java tests with one existing skip; the unchanged MCP suite passes 103 tests. Bounded native checks now verify surge-tail recovery across reload/session replacement, paired world convergence, ordinary shared-control acceptance and real-owner storm strikes. Visual and direct boost/mirror execution observations remain open, so M4 native acceptance remains partial. M5 bounded MCP lifecycle/travel checks pass; native visual acceptance and Guest-proximity triggering remain open. Co-op-only pause stays. Dated evidence belongs in the [implementation plan](docs/COOP_MP_IMPLEMENTATION_PLAN_V1.md).

M3 saves `$coopLightState` as one primitive String in sector memory. It contains canonical-light tombstones, pending requests, Host outcomes, applied reward ids and uncertain reward ids; parsed records, authority cursors and native callbacks stay transient. `$coopLightId` (`light:<UUID>`) and `$coopLightHostEntityId` on native hyperspace lights preserve shared identity across reload. Native Dweller encounter fleets carry `$coopLightEncounterFleet` only for the active local encounter. `CoopLightDeferredEngagement` uses transient scripts while a manually opened light dialog waits for its nonce-correlated shared claim; it cancels native fleet creation if the dialog closes, the light expires or the session adapter changes. No new saved Java DTO or XStream alias is required.

The October 20 MCP-only run adds bounded pending-save/retry, actual TCP reconnect recovery and automatic preclaim abandonment. Its final automatic conflict remains INCONCLUSIVE for rejection correlation; its held Host story was subsequently discarded by native reload. On October 21, native Guest-first loading exposed a real startup defect: Host permanently rejected the saved request before Guest's fleet mirror existed. Correction `47cdbc98dbcb` defers an unknown, dead or unplaced actor before committing any new result/tombstone; cached outcomes retain their original replay behavior, and ready actors in the wrong location/range remain rejected. A fresh native reload of the original campaign bytes now recovers that same request once, grants Guest seven points and a bounded bonus, and preserves Host progress 34. The independent audit passes 248 checks. Native fade removes the consumed light; that run's clear coordinated checkpoint 99j preserves Feb 25, c207 at `-55630143265062`, with 13 controls and 234 equal fields after explicit QA alignment. Pending-request native reload passes within those bounds; the later uncertain-grant Save/Load case passes within bounds on `8fd6b06`, and audit 99 now closes the bounded automatic reserved-Guest-lease contention and native handoff gate. Original failures and evidence limits remain in the [native acceptance report](docs/P26_M3_NATIVE_ACCEPTANCE_2026-10-20.md). M3 is complete within the agreed bounded release scope; P26 remains PARTIAL.

`CoopLightAuthority` sends a complete `LIGHT_SET` on static changes at a bounded 250 ms poll and every five seconds for remaining lifetime. The codec limits manifests to 384 KiB UTF-8 and the authority checks the escaped 1 MiB transport frame. `LIGHT_REQUEST` and `LIGHT_RESULT` carry durable, retried interactions; Host derives the actor from the session, commits the first valid claim, and resolves bonus/points from that actor's native range and proximity. Only the consuming player's native reward helper runs. A native grant that throws leaves an explicit uncertain marker and refuses automatic replay to prevent a duplicate reward. Guest native expiry is held until Host removes the light. Local visual phase, flicker and sound timing are not replicated.

The opt-in QA hook `CoopLightGrantFault` can interrupt one exact pending Guest PULSE or SENSOR_BURST after the native reward helper returns, before the uncertain marker is removed or the applied guard is written. Use `ss_act` verb `lightgrantfault` with `mode:"arm"` and the existing pending `requestId`; arming requires the configured agent bridge, diagnostics, a paused active Guest session and no uncertain/applied guard for that request. The arm binds to the current World, Sector, actor, request, light and action; it is transient and disarms on context replacement, mismatch or diagnostics disable. It consumes the arm before throwing once, and the Guest network catch preserves the campaign with pending plus uncertain state and no applied guard. `status` and `lights` expose `lightGrantFault`; explicit `mode:"status"` and `mode:"disarm"` remain available with diagnostics off through the loaded campaign's bridge. Disarming never edits the ledger. One injected post-native-grant Guest PULSE Save/Load case now passes within October 23 bounds on `8fd6b06`; M3 is now complete within the agreed bounded release scope.

Post-grant hook build `d44fbe3` passes a clean `test build`: 4,349 Java tests pass, one existing router test is skipped, and all 274 suites have zero failures/errors. The MCP bridge suite passes 79/79. These automated results precede the new claim/deferred probes and message hold; they are separate from the historical native runtime below.

Passive M3 probes now expose current manual/preclaim tokens and up to 128 actual ACCEPT/REJECT observations in `lights.lightClaims` and `screen.lightInteraction.claimState`, including reply token, sequence, direction and `matched`. Guest inbound `matched` records comparison against its current token; Host outbound observation alone does not prove Guest application. `deferredActions` reports pending attempts and a 256-event primitive journal with eviction counts, stable observation ids, the original token captured at queue time, token-read errors, owner/sector/player/dialog/light identities, cancellation reasons and native action invocation/return counts and failure details. `originalClaimToken` is passive diagnostic metadata; an unchanged live dialog/context can resume its queued intent after a fresh current claim is accepted. Reads never call the permission gate or renew a claim. `screen {lightId:"light:<UUID>"}` also scans that exact native light independently of the bounded general census, reporting alive, despawning and `fadingOutAndExpiring` with completeness/errors. Light table rows add the same exact fading tag. These probes are transient and do not upgrade older runs that lacked nonce/tag observations.

The Host-only QA action `lightmessagehold` can hold a real accepted claim reply after Host arbitration (`stage:"claim_reply"`) or a real `LIGHT_REQUEST` before Host application (`stage:"consumption_request"`, exact `action`). Arm/release require the configured bridge, diagnostics and a paused active Host session; arm selects a canonical light and a 1–600 second lifetime, default 30. The deadline begins at arm; use an explicit 600 seconds for planned native battles, and do not claim held coverage beyond that deadline. The first matching token/request id latches; only that logical message's matching retries are suppressed. Release uses the original envelope through ordinary send/dispatch, and its receipt proves enqueue/dispatch only. Timeout drops the copy; connection/session/sector/handler change invalidates it, with no delivery forced across contexts. Drop/status remain available for cleanup with diagnostics off through a loaded campaign's bridge. Drop never cancels the gameplay request or edits a ledger; ordinary retries can resume once the hold ends. All four modes use `ss_act` without socket retries. Audit 99 closes bounded automatic reserved-Guest-lease contention and native handoff in 744 checks. Audit 93 passes bounded pending re-engagement through acknowledgement/fading, with the separate case 78 reconnect proof; the same queued observation across reconnect remains unobserved. Late accepted replies after expiry or session replacement, isolated owner/handler replacement and private-map retirement are deferred, unpassed and non-blocking for M3.

Build `ca1f5b2` passes a clean `test build`: 4,378 Java tests pass, one existing router test is skipped, and all 276 suites have zero failures/errors. Focused `CoopNetPumpTest` passes 340/340, including both-role late-Leave teardown, fresh-session and later-drop regression coverage. Source/build/deployment audit 50b passes 1,162 checks. Earlier `8fd6b06` passed 4,377 Java tests plus that skip across 276 suites and MCP 81/81; those counts retain their runtime scope.

Native uncertain-grant audit 18 passes 352 checks on `8fd6b06`, closing only the narrow Guest PULSE post-grant Save/Load/replay subcase. Case 08 holds a real consumption request, trips the one-shot hook after the native reward returns and leaves exact P+U/T with no A. Native save 09 and its XML audit measure one queued burn reward of 0.7502623, six points and one light. Native Load on both clients retains the guards; four new native refusals over 6.516 seconds and 16 held samples spanning 11.570 seconds show no second grant. Post-load save 17 has Guest progress 94 from 88 plus six queued points, with no queued points left. Total burn budget falls by 0.0008291, consistent with native travel drain; the exact per-frame path is unmeasured. Startup clocks differ before explicit QA alignment. The same-JVM `lastTrip` receipt persists while both active arms are false; no arm is serialized. Case 04's cooldown setup failure stays preserved. See the [bounded native evidence](docs/P26_M3_NATIVE_ACCEPTANCE_2026-10-20.md). Both broad M3 release groups are accepted within the agreed bounded scope.

The earlier 2026-10-18 M3 clean build passed 4,324 Java tests, with one existing router skip; its focused run passed 686 and Node bridge/offline passed 77. Guest release correction `2e2dc63` passed 4,331 Java tests plus one existing skip and 335 focused `CoopNetPumpTest` tests. Actor-readiness correction `47cdbc98dbcb`, used for the native evidence below, passes a clean build with 4,334 Java passes, one existing router skip, zero failures/errors and 273 suites; focused `CoopLightWorldTest` and `CoopLightAuthorityTest` pass 26 and 21 tests. These are the previous runtime's counts, not verification of the new QA tools. Those automated passes do not close the remaining native gates. `lights.actorBonus` reads existing native burn/sensor travel reserves without creating a script. Native topography points can remain queued in `AbyssalLightBonus` while paused; inspect the normal native save XML for reserves and `pendingTopographyPoints` before judging settled intel, then compare actor-owned deltas separately from the strict shared-world diff.

Subsequent native checkpoint load 19 passes 26 checks of 99j's exact durable result/applied/tombstone rows, zero pending/uncertain state, consumed-light absence and progress 34/88. Initial delayed manual case 22a passes bounded cancellation through late acceptance in 3,299 checks without opening a fresh generation. A separate repeat now passes bounded native fresh-generation isolation in 11,097 checks: G2 stays deferred through G1's old accepted lease, creates its sole native fleet only with fresh acceptance, and LOW Leave cleans that exact fleet once. Complete ledgers/progress stay unchanged. Those runs expose no wire nonces, so their correlation remains temporal and behavioral despite the new probes. The later uncertain-grant native Save/Load case passes within bounds; pending DWELLER re-engagement still requires consumption created by native `battleContextCreated`, which story/Leave does not produce. Audits 93 and 99 close the agreed bounded pending re-engagement and automatic contention/handoff checks; owner/session edge cases remain deferred and unpassed.

Native audit 28 passes 181 checks on `8fd6b06`: native Leave cancels an exact queued action, then a fresh manual story receives N2 before Host releases its original held N1 ACCEPT. Guest observes the actual old sequence with N1/current N2 and `matched:false`; the fresh lease/story survives and the cancelled action stays at zero executions/returns. No selected manifestation/P or ledger/progress change appears. The light stays alive/unfaded in the sampled reads. This is one same-session Leave/fresh-generation boundary, with no N2 deferred choice or combat; audits 93 and 99 now close the agreed bounded release checks, while expiry/new-session replies and isolated owner replacement remain deferred and unpassed. Native autosave retention is three, so later saves prune older profile slots; immutable 99j and 05/07/09/17 backup bytes remain preserved.

Native audit 55a passes 44 checks on `ca1f5b2` of same-session claim-pending reconnect: both clients enter grace and resume, the original held ACCEPT is discarded without delivery, and the unchanged open dialog executes its queued Wait once after a fresh matched current ACCEPT. The original token is diagnostic metadata, not permanent authorization. Helper 55 retains its ERROR from expecting zero executions; 55a records the supported fresh-permission behavior. One Greater Manifestation is observed, with no consumption or light-ledger/progress increase. This does not prove cancellation, new-session/expiry packet handling, exact native stale-Leave priming replay, native Leave cleanup or queued-reward XML conservation. The forced story was discarded before combat; restoration is separate from this bounded pass.

Native case 78 on `ca1f5b2` passes 1,395 live checks of a battle-created pending DWELLER through same-session reconnect, using harness `d21b834`. Independent audit 79a-002 passes 309/309 checks. One explicit 600-second drop/rearm renewal preserves the same logical request with an unchanged full Host ledger across the gap; the original and later wire envelopes remain separate evidence. After native WIN on both clients, a 25-second discard produces actual grace and same-session resume. Reconnect invalidates the latest held retry with positive time remaining, and ordinary retry commits one Host result/tombstone and one Guest applied guard/tombstone. Guest P becomes zero with no U; settled progress remains 34/88 from the post-WIN baseline. This covers no combat inventory conservation, queued native reward XML, loot, native cleanup or pending re-engagement. Case 65 and its later audit failures remain preserved. Audit 99 closes bounded automatic reserved-Guest-lease contention and native handoff in 744 checks. Audit 93 passes bounded pending re-engagement through acknowledgement/fading, with the separate case 78 reconnect proof; the same queued observation across reconnect remains unobserved. Late accepted replies after expiry or session replacement, isolated owner/handler replacement and private-map retirement are deferred, unpassed and non-blocking for M3. Both broad M3 release groups are accepted within the agreed bounded scope. The renewal helper passes 91 MCP tests and 14 watcher tests; these are separate from the Java runtime build.

Independent audit 93 passes 358/358 checks of a native second-fight intent while a genuine Guest DWELLER request awaits acknowledgement. The same native Wait observation remains awaiting_claim under P; after natural hold expiry, ordinary retry commits the original request and light_fading cancels the queued observation with zero action executions or returns. This is complementary functional coverage with separate case 78/audit 79a-002 reconnect evidence and the source P-or-T availability guard; the same queued observation through reconnect remains unobserved. Audit 99 passes 744/744 checks with zero failures or errors on unchanged Java runtime `ca1f5b2f6610`: an accepted Guest reservation blocks a later native Host trigger, then automatic handoff permits serial native LOW dialog-fleet creation and cleanup. Native encounter fleets are detached dialog targets; physical world-fleet registration is not claimed. Simultaneous first-claim fairness and a delivered conflicting wire REJECT remain unobserved. M3 is complete within the agreed bounded release scope after audits 93 (358 checks) and 99 (744 checks). Late accepted replies after expiry or session replacement, isolated owner/handler replacement and private-map retirement remain deferred, unpassed and non-blocking for M3. Checkpoint `99b-final-native-checkpoint.json` saves and hash-verifies both Mar 22, c207 campaigns and backup copies. P26 remains PARTIAL. M4/M5 bounded MCP checks pass; native visuals remain open. Guest-proximity triggering remains unbuilt.

Host rejects a fresh claim for an expired/consumed light and rejects a new Dweller consumption while another actor holds its shared interaction. Replaying an already committed Host result preserves its original decision. Manual Dweller actions without a live session adapter retain Leave and create no fleet.

Native opposing-claim audit 44 passes 7,166 checks through capture 51: Guest's claim reaches Host, receives the matching exact-light busy-owner rejection, creates no fleet, and Host LOW Leave cleans its exact manifestation once before both holders release. The original watcher later fails after native Leave clears Host's ordinary pause intent and delayed Guest screen state finally unmasks it. That uncontrolled tail is excluded; no full-run held-state or final world-equality pass is claimed.

Constructed native lifetime-expiry audit 17 passes 7,085 checks over 696 samples. Separate QA copies shorten only Host's selected native light lifetime to 0.5 campaign days; native advancement expires it while Guest's manual action waits. Guest adds only that removal tombstone, Host's ledger stays unchanged and neither actor gains a fleet or reward. Host arbitrates the queued claim after 60,001 ms and rejects it with `light_unavailable`; Guest's story closes automatically. This covers bounded native expiry and late rejection, not natural generation, direct tag readback, private deferred-map retirement or a late accepted reply.

Native session/campaign replacement audit 66 passes 153 checks. Host leaves while Guest's action waits; Guest retains the Leave-only story until native Leave, then shows the session-ended notice. Both clients use native Load Game to load unmodified copies of checkpoint 99j and join a distinct session within the same JVMs. Two held captures 90.138 seconds apart find no old manifestation or reward, with the same players, progress 34/88 and ship identities. The older checkpoint restores its original ledger/clock/cargo; those rollbacks are not rewards. This proves bounded lifecycle disposal, not an isolated in-place handler swap or delivery of an old accepted reply into the new session. M3 is accepted within the agreed bounded release scope; the other lifecycle boundaries remain deferred and unpassed. October 22 teardown closed the test clients and removed the temporary 60-second launch delay; original checkpoints remain unchanged.

`coop.sessionStats` holds a `CoopSessionStats` bean, XStream-aliased `coopStats`/`coopStatsPlayer`/`coopStatsLoss` in `CoopModPlugin.configureXStream`. The options keys and the two flags are plain strings, so they cost nothing to rename beyond the migration every existing save would need.

One class reaches a save without a key of its own: `coop.colony.CoopExpeditionWarningIntel` is an intel entry that also registers itself with `sector.addScript(this)`, so it serializes under its own class name with **no alias**. Renaming or moving it breaks every save that carries one. Guest saves are also missing the vanilla spawner and `BarEventManager` scripts the Phase 13 suppressors remove, which is why a guest save is co-op-only (see the plan's guest-save policy).

`coop.guestFleetSnapshot` holds a `CoopGuestSnapshot`: the guest's fleet, cargo, credits and officers as the host last received them, XStream-aliased as `coopGuestSnap` (plus `coopGuestSnapShip`/`coopGuestSnapStack`/`coopGuestSnapOfficer`). It is refreshed on every host save and **never read back by v1 code. That is a decision (2026-06-10), not dead state — do not delete it.**

It exists for one scenario: a guest who loses their save. A fresh same-seed re-roll passes the campaign-id check but hard-rejects at the fingerprint once host campaign state has drifted, with no heal path, so the host save is the only surviving record of what the guest owned. The restore flow that would consume it is sketched in the plan's Maybe list ("Guest-save recovery"). Two consequences worth knowing:

- The store's `clear()` drops only the in-memory copy. It never removes the key from a save — an older snapshot is still the recovery material.
- A snapshot only appears once a guest has connected and sent one (`GUEST_SNAPSHOT`, every 30 s). A host that saves before that leaves whatever the previous session wrote.

### Files in `saves/common`

Two, both written through `SettingsAPI`'s `...Common` calls, which append `.data` to every name they
are given. Neither is sector data, so neither costs a save migration or an XStream alias.

| File | Written by | Holds |
| --- | --- | --- |
| `coop_options.json.data` | `coop.config.CoopOptionsStore.writeOverrides` and the Phase 31 launcher | the player's option overrides, plus the launcher's one-shot `-D`-only keys |
| `coop_saves.json.data` | `coop.save.CoopSaveIndex.recordCurrentSave`, from `CoopModPlugin.afterGameSave` | one row per save the mod watched being written: `campaignId`, `saveDirName`, `characterName`, `level`, `gameDateTimestamp`, `gameDate`, `savedAtMillis`, `autosave`, `role`, `seedString` |

The save index is what lets the launcher answer "which save is this invite's campaign in?" — the
engine's own save list has no campaign id in it. Retention is 8 rows per campaign and 16 campaigns,
so the file stays three orders of magnitude under the engine's 1 MB write cap. `saveDirName` is read
inside the hook every time through a `MethodHandle` on `CampaignEngine.getSaveDirName()` and never
cached: the engine swaps that field to the folder being written for the duration of an autosave or a
save-into-a-new-slot. Rows are allowed to name folders the engine has since pruned; the reader stats
them. A row is skipped entirely when the sector has no `coop.campaignId`.

The launcher writes `coop.expectedCampaignId` into `coop_options.json.data` to say which campaign an
invite is for. `CoopModPlugin.publishLauncherProperties` republishes it as a system property and then
strikes it out of the file, exactly as it does `coop.adoptCampaignId`; `coop.save.CoopCampaignGuard`
reads it at `onGameLoad`, and warns without blocking when the loaded save belongs to a different
campaign.

## Build, Test, And Package

Use the repeatable build script with the 0.98.5a-RC10 install:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File 'K:\Starsector\mods\coop\scripts\build.ps1' -BaseInstallRoot 'C:\Program Files (x86)\StarsectorRC10'
```

From the checkout, pass the same engine path to Gradle:

```powershell
.\gradlew.bat '-PstarsectorCore=C:\Program Files (x86)\StarsectorRC10\starsector-core' clean test build
```

Use `test` to run the suite or `jar` to rebuild only the main mod jar. The tests read
`starfarer_obf.jar` from the selected install and check the launcher version, fast-forward controls
and star-system methods against the mod. Use a full game install with JDK 17 for Gradle.

The packaged mod jar is written to:

```text
K:\Starsector\mods\coop\jars\coop.jar
```

Confirm the jar exists:

```powershell
powershell -NoProfile -Command "Test-Path 'K:\Starsector\mods\coop\jars\coop.jar'"
```

### Launcher

`Coop Launcher.cmd` at the mod root is what a player starts. It resolves the install root two levels
up from itself and runs `<install>\jre\bin\javaw.exe`, so there is no JRE to install and no
execution-policy prompt.

| Thing | Where |
| --- | --- |
| Source set | `src/launcher/java`, package `coop.launcher` |
| Tests | `src/test/java/coop/launcher`, in the main test source set |
| Jar | `jars/coop-launcher.jar`, from `launcherJar`; `build` depends on it |
| Runtime classpath | `jars/coop-launcher.jar`, `jars/flatlaf.jar`, `jars/coop.jar`, `starsector-core/json.jar`, `starsector-core/log4j-1.2.9.jar` |
| Log | `mods/coop/coop-launcher.log`, next to the `.cmd` |

FlatLaf (Apache-2.0) is fetched by Gradle into `jars/flatlaf.jar` via `copyLauncherLibs` and sits on
the `.cmd`'s classpath alongside `coop-launcher.jar`.

The main window uses a shared CardLayout for Host/Join and a fixed footer. Campaign, network,
installation and Settings panels live in owned dialogs; Logs is a modeless window that does not
consume setup height. `CoopLauncherLayoutTest` checks both roles and log-window stability on a
desktop (skipped in a headless environment). `COOP_LAUNCHER_PREVIEW=host|guest` stages sample
connection results without probing the network; `host-logs` also opens Logs and `install` opens
installation details. Preview skips the update check, public-address lookup and stale-consent write.


**Naming the save to load.** `CoopSaveIndexReader` reads `coop_saves.json.data`, refuses a `version`
above 1 rather than guessing at it, and joins every row to what is on disk: a row naming a folder the
engine has pruned is dropped, a surviving row gets its folder's `descriptor.xml` parsed (JDK DOM,
DTDs off, root's own children only, because the file nests a whole mod list inside itself) and the
descriptor wins every display field, and a row with no `saveDirName` is matched by `characterName`
plus `gameDateTimestamp` against those same descriptors. `CoopCampaignPicker` turns that into the
host card's **Campaign** drop-down (New first, then one entry per campaign with a save here, newest
first, campaigns this install only ever guested in left out) and into the one advice line under each
card. Picking a save greys the seed, sector size and star age. `CoopInvite` carries the pick as a
`cid` query parameter, last in the line and optional on the way in, so an invite from a host on an
older release still parses. `refreshSaveIndex` runs on the worker with the same generation counter
the connection check uses, on install adoption, on window focus and on game exit; at Launch the id
goes into `coop.expectedCampaignId`, blank for a new campaign.

**The launcher writes two files outside `saves/common`.** `CoopInstallFixer` applies the two install
edits the mod itself cannot reach, on a **Fix** button hanging off the row that failed:

- `<install>\vmparams`, ported from `Set-CoopVmParams` in `scripts/launch-host.ps1`. Copy to
  `vmparams.backup` unless one exists, drop every existing `coop-forks.jar` entry in any spelling
  `CoopVmparamsText.isForksEntry` accepts, insert `..\mods\coop\jars\coop-forks.jar;` after the
  ` -classpath ` marker, write the bytes back through `ISO-8859-1` with no trailing newline. Refused
  when the file has no ` -classpath `, spans several lines, or the install has no `jre\bin\javaw.exe`
  (a modded-JRE `.bat` setup, whose `vmparams` the JVM never reads). `-Dcoop.*` is never stripped;
  that row stays a warning about flags somebody set on purpose.
- `<install>\mods\enabled_mods.json`, re-emitted in the vanilla two-space shape with `"coop"`
  appended and the other ids in their original order. Created when absent; refused when the file is
  there and does not parse.

An `AccessDeniedException` (a game under `Program Files`) offers an elevated relaunch:
`powershell -NoProfile -Command Start-Process -Verb RunAs` on `java.home\bin\javaw.exe` with the
running `java.class.path` and `CoopLauncherApp.APPLY_FIX_FLAG`, after which the unelevated instance
closes. The classpath's double quotes are built PowerShell-side with `[char]34` so `ProcessBuilder`
never sees a double quote to swallow. `CoopLauncherApp.elevatedRelaunchCommand` is unit-tested;
`elevatedRelaunchFailure` (the UAC answer) is not testable and is kept to one `waitFor` and a log
line.

**`starfarer.api.jar` is not on that classpath, on purpose.** The launcher reuses `CoopPortMapper`,
`CoopConnectionDoctor` and `CoopOptionsRegistry` out of `coop.jar`, and none of them link to the game
API on the paths the launcher walks. Any launcher code path that reaches the API is a bug in the
launcher, not a missing entry in the classpath: fix the code. `sourceSets.launcher.compileClasspath`
in `build.gradle` leaves the API jar out so the compiler catches it first.

## Clean

Use the clean script:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File 'K:\Starsector\mods\coop\scripts\clean.ps1'
```

This removes only:

```text
K:\Starsector\mods\coop\build
K:\Starsector\mods\coop\jars\coop.jar
```

## Two-Client Local Coop Test

The checkout lives inside an older RC8 install. Build against RC10 and launch the isolated
profiles below. The build writes to the checkout's `jars` folder, leaving the RC10 install alone.

```powershell
$baseInstall = 'C:\Program Files (x86)\StarsectorRC10'
$testRoot = Join-Path (Get-Location).Path 'tmp_ff_analysis\rc10-smoke'
.\scripts\setup-two-client-test.ps1 -BaseInstallRoot $baseInstall -TestRoot $testRoot
```

Build and deploy the current coop mod into both test clients:

```powershell
.\scripts\build.ps1 -BaseInstallRoot $baseInstall
.\scripts\deploy-to-test-clients.ps1 -SkipBuild -TestRoot $testRoot
```

Launch host and guest:

```powershell
.\scripts\launch-host.ps1 -TestRoot $testRoot -Port 7777
.\scripts\launch-guest.ps1 -TestRoot $testRoot -HostAddress '127.0.0.1' -Port 7777
```

After both clients load a campaign, inspect coop log lines from both profiles:

```powershell
.\scripts\tail-two-client-logs.ps1 -TestRoot $testRoot
```

On screen, both clients draw a coop line under the vanilla fps overlay (top-right): `HOST · session active`, `GUEST · session active · paused by host`, and on the guest the clock drift in whole game-hours once it reaches an hour. `-Dcoop.hud.disable=true` turns it off. The guest's New Game dialog shows the join target on its Continue option and pins seed, sector size and star age; `-Dcoop.sectorSize=small|normal` and `-Dcoop.sectorAge=young|average|old|mixed` override the panel defaults on both roles when a non-default world is wanted. `-Dcoop.clock.disable=true` turns off the Phase 7c clock reconciler (guest only). The Phase 20 networking properties (`coop.hostPort`, `coop.connectHost`, `coop.connectPort`, `coop.password`, `coop.maxGuests`, `coop.reconnectGraceSeconds`, `coop.portMapping`, `coop.debug.wiretap`, `coop.debug.wiretapSample`) are documented with their defaults in `docs/player/INSTALL.md`, "Every setting".

Rejoin by loading the guest's coordinated autosave. For a fresh start, `-AdoptCampaign` allows one campaign ID change. The guest loses prior progress and must still match the host's seed and sector fingerprint. Check the `COOP-SEED` doctor line and the differing rows below it when available.

Expected Phase 3 evidence:

```text
Host log: inbound PING and outbound PONG
Guest log: outbound PING and inbound PONG
```

## Diagnosing desktop lag at the native launcher

The [launcher monitor](tools/lag-monitor/README.md) records CPU, GPU, paging, disk, foreground PID
and a timer heartbeat, then compares the idle, Host-only, both-launcher and recovery periods.
Its controlled mode requires both test clients closed and their bridges disabled; it leaves game
configuration unchanged and closes only the processes it creates. Leave the native windows at the
launcher without pressing Play. Use `-ElevatedTrace` when software frame timing is needed: Windows
requests UAC consent for the recorder alone, while the monitor and games retain normal permissions.
The raw ETL and reports stay under ignored `tmp_ff_analysis/lag-monitor/`.

```powershell
pwsh -NoProfile -File scripts/monitor-client-lag.ps1 -Mode Launchers -ElevatedTrace -BaselineSeconds 6 -SingleSeconds 6 -BothSeconds 30 -RecoverySeconds 6
```

Counter or frame captures at the native launcher do not verify campaign replication. M3's native
acceptance checklist remains open until both campaigns can run the specified checks.

On the test machine, interacting with both modern launchers caused DWM flip gaps up to 6.93 seconds.
The built-in legacy launcher removed the observed stall: the repeated active-interaction capture
had a maximum 4K gap of 38.02 ms, with the user reporting a responsive desktop. Enable it in both
test copies while they are closed:

```powershell
pwsh -NoProfile -File scripts/set-test-launcher-mode.ps1 -Mode Legacy
```

This changes only `legacyLauncher` in each copy's native `data/config/settings.json`. The helper
backs up both files with SHA-256 receipts, preserves comments/encoding, and rolls back its changes
if either write fails. `-Mode Modern` restores the modern launcher. Run it again after rebuilding
test copies with `setup-two-client-test.ps1`, which recopies the base installation's settings.
The legacy UI has Play, Mods, resolution, fullscreen and sound controls; it omits the modern
memory, AA and UI-scaling controls. Native game initialization still uses the saved preferences.

## Agent Bridge And Starsector MCP (Phase 30)

`coop.debug.CoopAgentBridge` is a dormant localhost TCP listener for driving smoke checks from an agent instead of from two pairs of eyes. It is gated on `-Dcoop.debug.bridge=<port>`: with the property absent, unparsable, or `0`, no socket is opened and nothing is logged. It binds 127.0.0.1 only, accepts up to four clients at once, and services a few commands per frame on the campaign thread.

Add the switch to either launch script:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File 'K:\Starsector\mods\coop\scripts\launch-host.ps1' -Bridge
powershell -NoProfile -ExecutionPolicy Bypass -File 'K:\Starsector\mods\coop\scripts\launch-guest.ps1' -Bridge
```

| Instance | Property appended | Port |
| --- | --- | --- |
| host | `-Dcoop.debug.bridge=7801` | 127.0.0.1:7801 |
| guest | `-Dcoop.debug.bridge=7802` | 127.0.0.1:7802 |

The switch goes through the existing `-ExtraJvmProps` path, so the catch-all `-Dcoop.*` strip in `Set-CoopVmParams` clears a stale port from the previous run. A launch without `-Bridge` leaves no bridge property behind. The **Agent bridge** checkbox in the launcher's Settings window does the same job for a launch driven from the launcher: it writes the same two ports, 7801 hosting and 7802 joining, unless the port field beside it says otherwise.

Read verbs include `status`, `fleets`, `cargo`, `market`, `markets`, `barpool`, `survey`, `visibility`, `ownfleet`, `hirable`, `colonizable`, `landmarks`, `entities`, `intel`, `feed`, `screen`, `streams`, `lights`, `wrecks` and `encounters`. Actions include `teleport`, `pause`, `ability`, `setcr`, `give`, `addship`, `objective`, `surveyset`, `expedition`, `rep`, `netfault`, `save`, `mark`, `memory`, `clockalign`, `streamadd`, `streamdespawn`, `lightspawn`, `lightgrantfault`, `lightmessagehold`, `wreckspawn`, `wreckconsume` and `encounterspawn`. Selected payloads:

Encounter-aware `teleport`, entity `memory`, `objective` and `surveyset` accept shared `coopenc_*` metadata keys. `entities` reports canonical `id`/`orbitFocus` with native `engineId`/`orbitFocusEngineId`; `screen` reports canonical `interactionTargetId` with `interactionTargetEngineId`. Objective and survey action readbacks retain their requested canonical id and report the local native `engineId`. Default diffs ignore those native diagnostic ids while comparing canonical references.

| verb | shape |
| --- | --- |
| `status` | adds `pause`: `blockingScreenOpen` on both roles, plus `hostIntent` / `guestIntent` / `guestKeyIntent` / `guestScreenIntent` / `eitherInCombat` / `effective` on the host. When an advance stalls, that block says which term of the coordinator's OR is holding the clock. Also `reliable`: `unacked` (actions this side has written and not had acknowledged — the queue the replay walks), `duplicatesDropped` (replayed messages this side had already applied) and `appliedSeqs` (how many applied sequence numbers it still remembers). That trio is the whole check a `netfault` run makes, and none of it is visible from outside otherwise. |
| `fleets` | a player fleet and its mirror on the other client are both keyed `coopFleetId: "player:<playerId>"`, so one logical fleet is one row on both instances. The local engine id stays in `engineId`. |
| `cargo` | the local player fleet's load and its three independent limits — `cargoSpace`, `fuelSpace`, `personnel`, each `capacity` / `used` / `free`, where `free` is vanilla's own `$cargoRoom`-style subtraction and goes negative when the fleet is over. `overloaded` is the OR of the three and `over` names which. Each instance answers for its own fleet, so a `cargo` diff is two different fleets, not a desync check. |
| `visibility` | `lines` is the probe's text dump; `view` is the same computation as a `coopFleetId` to visibility-level map, guest-actual against host-estimate, so the two sides' maps are directly comparable. |
| `markets` | enumeration only (`marketId`, `name`, `factionId`, `size`, `locationId`). It does not stock anything — that is `market`'s documented host-side dock equivalence. |
| `colonizable` | the uncolonized planets nearest the local player fleet, `limit` (default 10), `maxLy` and `neutralOnly` optional. Rows carry the planet's location-local `x`/`y` — hand `teleport` those with the `systemId`, or hand it the `planetId` as its `entityId`; planets orbit, so deriving the pair from the orbit definition is work with a wrong answer at the end of it. `marketsInSystem` counts economy markets in the planet's system and `neutralOnly` keeps only the 0 rows, which is "somewhere no faction is sitting" without a cross-reference against `markets`. `distanceLy` is 0 inside the fleet's own system and `distanceSu` is 0 outside it, so the pair sorts "here first, then nearest". The filter is vanilla's, and its authority is the core UI class `PlanetSurveyPanel` rather than `rules.csv` — two of the four location gates (`system_abyssal`, deep space) exist in no rule and in no API source. Survey level and unexplored ruins are reported rather than filtered: both block vanilla's colonize button, and both are things the run clears itself. |
| `streams` | live non-dynamic hyperspace streams keyed by host terrain id (guest replicas use `$coopStreamId`); kinds, all non-color params, segment geometry/faders, fade noise/counters, canonical timeline, native surge sweep cursor and effective brightness sampled every 1000 units. Each table and row carries the campaign timestamp. `ss_diff` refuses unmatched timestamps; compare under the shared pause. |
| `lights` | read-only native light table with `fadingOutAndExpiring`, saved-state counts, native actor burn/sensor reserves, `lightClaims`, `deferredActions` and `lightGrantFault` (`armed`, `arm`, `lastTrip`, `lastDisarm`). `status` carries that fault receipt plus `lightMessageHold`. Reading them never grants a reward, creates an arm or renews a claim. |
| `lightgrantfault` | action-only QA hook, `{mode:"arm", requestId:"<existing pending UUID>"}`, `{mode:"status"}` or `{mode:"disarm"}`. Arm only an exact existing non-DWELLER local request while delivery is held. Read that UUID with `memory {scope:"global", key:"coopLightState"}` without a `value`; never fabricate or replace the ledger. All modes use `ss_act` and are never retried after a dropped socket. The one-shot post-native-grant interruption leaves pending plus uncertain state and no applied guard for native Save/Load testing; disarm changes no saved state. |
| `lightmessagehold` | action-only Host QA hold. Arm `{mode:"arm", stage:"claim_reply", lightId, seconds?:1..600}` or `{mode:"arm", stage:"consumption_request", lightId, action:"PULSE"\|"SENSOR_BURST"\|"DWELLER", seconds?:1..600}`; default 30 seconds from arm, explicit 600 for planned battle checks. Other modes are `{mode:"status"}`, `{mode:"release"}` and `{mode:"drop"}`. Release consumes the hold and uses the original real envelope; `releaseDisposition` reports enqueue/dispatch, not native application. Status/drop permit cleanup with diagnostics off. |
| `wrecks` | floating hyperspace entities with the exact native `DerelictShipEntityPlugin`, keyed by canonical `$coopWreckId` when managed and local engine id otherwise. Rows include pose, native age/lifetime, ship variant/condition/name, lossless string `salvageSeed`, the complete encoded `recipe`, `managed` and `fading`. The table carries `campaignTimestamp`, `candidateCount` and `truncated`; at most 100 rows are returned. Local engine ids and discovery can differ across clients. |
| `wreckspawn` | host-only QA action, `{anchor:"host"}` (default) or `{anchor:"guest"}`. The selected live fleet must be in hyperspace. Calls the native nearby-events floating-wreck roll up to 20 times, retaining native skip probabilities, RNG, ship/salvage recipe and placement; reports `created`, `attempts`, new `engineId` and campaign timestamp. A false `created` is a native no-spawn result. It does not bypass chance or synthesize an abyss encounter. |
| `wreckconsume` | QA action on either co-op role, `{wreckId:"wreck:<canonical suffix>"}`. Requires a managed hyperspace wreck, starts vanilla `Misc.fadeAndExpire`, and reports `fading:true`. This tests the same fading/disappearance detector used by salvage, including consumption propagation and tombstones. It grants no loot and does not test the native interaction/recovery UI. |
| `encounters` | Recipe-bearing abyssal systems keyed by Host instance id. Each row includes the structured saved recipe plus a fresh gameplay manifest of in-system and linked hyperspace members: canonical ids, spec, position/radius, orbit/focus, threat tag, survey/ruins/hint state and native ghost-wreck salvage. It also verifies sector/location lookup for each canonical id and reports legacy, missing and untracked members. Encounter `ss_diff` requires matching paused timestamps and untruncated tables, excludes cosmetic names/catalog ids and returns bounded differences with the full mismatch count. Optional `{"lifetime":true}` adds read-only Host despawner inputs and `canDespawn`; Guest reports unavailable. Omit it for the unchanged default manifest/comparison. |
| `encounterspawn` | Host-only QA action, `{creator:"parent"}` or `{creator:"dire"}`, with exact `x`, `y`, `depth` and optional `threatRollRan` and decimal-string `seed`. Calls the native creator once and requires exactly one new temporary abyssal system. The optional seed override is scoped to that call and cleared in `finally`; special selection remains native. No calendar writes occur. This prepares reproducible live M2 fixtures and does not prove organic encounter cadence or solo-Guest triggering. |
| `clockalign` / `ss_align_clocks` | explicit QA action before starting a fade or recording mature terrain. The MCP helper checks both clients share an active session and effective pause, advances only the lower clock to the higher timestamp (at most one game day), then rereads both. It changes the calendar/cache, not native terrain timers: never repeatedly align during a fade. That manufactures a phase difference. Compare naturally equal timestamps during the fade. Normal clock reconciliation remains unchanged. |
| `streamadd`, `streamdespawn` | Host-only live-test actions. Add a seasonal stream for the current month and cycle or start a zero-delay, ten-day despawn on active seasonal streams. `streamadd` reports `created`, new ids and configuration diagnostics. An exhausted native route list creates no terrain. Once all seasonal terrain is gone, explicit `{rearmUsedRoute:true}` temporarily rearms one used route through the native builder and restores its used flag. It refuses live seasonal terrain, absent/empty config or remaining unused routes, and requires actual new terrain. Actions are never replayed after a dropped bridge socket. |
| `landmarks` | hypershunts, cryosleepers, gates, stable locations and the gate hauler, filterable with `kinds`. Not all one-per-sector — a stock sector has 15-20 gates and more stable locations, which is what `kinds` and the default limit of 25 are for. The two colony-relevance ranges are read live off `ItemEffectsRepo.CORONAL_TAP_LIGHT_YEARS` and `Cryorevival.MAX_BONUS_DIST_LY` rather than copied, and are omitted rather than guessed if the read fails; vanilla measures them from the colony, not the fleet, so the row's `distanceLy` is not the distance the game tests. There is no `occupied` field on a stable location because vanilla deletes the entity when you build on it, so one that still exists is free. |
| `entities` | everything in one location — `system` (id, name, or `"hyperspace"`; default is wherever the local player fleet is) and `kinds` (`planet`, `station`, `jumpPoint`, `relay`, `base`, `fleet`, `other`). Rows carry `id`, `name`, `kind`, `type`, `faction`, location-local `x`/`y`, sorted `tags`, `orbitFocus`, `hidden`, `discoverable` and `marketId`, capped at 300 with a `truncated` flag. **Asteroids, orbital junk, ring bands and non-debris terrain are dropped by default** and `clutterExcluded` says so: in Corvus and Askonia those four ate the entire 300-row cap and the system's gate never appeared in a list of everything in the system. Terrain is judged by its terrain id rather than its class, so a debris field stays — it is a salvage target that happens to be implemented as terrain. Passing `kinds` at all turns the filter off (asteroids are only reachable as `other`, and filtering out what you asked for is not an answer), as does `includeClutter: true`. **This is how you get a hidden base's id.** `base` is decided by the market being hidden — the same discriminator the replicator uses — and is tested before `station`, because a hidden base is a station too. `teleport` never refused those ids; nothing emitted them. `landmarks` covers worldgen one-offs by tag and `markets` covers the economy, and a runtime-minted base with a market outside the economy index is in neither. The `marketId` on a base row is the key to look up in `status`'s `baseMarketIds` to see whether the guest has paired it. |
| `intel` | the local player's intel entries: `class`, `title`, sorted `tags`, `isNew` / `isEnding` / `isEnded` / `important` / `hidden`, `factionId`, and an `extra` object — `progress` / `maxProgress` / `factors` for anything descending from `BaseEventIntel`, plus whatever the mod's own pages report through `CoopIntelFacts` (the expedition warning's kind/status/target/ETA, the stats page's team totals). `filter` is a case-insensitive substring of class or title, `limit` defaults to 50. The title comes from `getSmallDescriptionTitle()`, which is what `BaseIntelPlugin` delegates to `getName()`; `getName()` itself is `protected` and the sandbox forbids the reflection that would open it. A separate `hostileActivity` block answers `present` / `progress` / `factors` straight off `HostileActivityEventIntel.get()`, so "no Hostile Activity on the guest" is a positive answer rather than the absence of a row — the entry can be present and hidden, and a scan would call that absent. |
| `feed` | the last 200 co-op feed lines this instance posted, oldest last, `limit` default 20. Each is `atMillis` / `kind` / `text` / `color` (`#RRGGBB`, or empty for the feed default). **It survives the session ending** — the ring is cleared only by a full reset, not by `endSession()` — which is the point: what the guest's screen said as the link died is asked after the link died. It is a separate ring from the intel page's twenty-row event list, not a widening of it; the page is a screen and twenty rows is what fits, this is a transcript. `sessionEnded` distinguishes "there was a session and it is over" from "there has never been one", which `role: NONE` alone cannot. |
| `screen` | what the UI is doing: `state`, `paused`, `uiAvailable`, `dialogOpen`, `menuOpen`, `fastForward`, `interactionDialog` (the plugin's class) with `interactionTargetId`/`interactionTargetName`, `coreTab`, `coopDialog` (`kind` / `title` / `shown` for reconnect, desync, lobby or connecting), and the same `pause` block `status` carries. Optional `{lightId:"light:<UUID>"}` selects a canonical light's actual production claim holder and scans its exact native flags independently of the general census. Read-only `lightInteraction` adds `claimState`, cached `deferredActions` and `nativeLight`, alongside current/queued native targets and at most 16 weak exact-fleet traces with cleanup/removeEntity call-return counters, native membership/alive/expired/location fields and explicit errors. Reads acquire or renew no claim. An unregistered fleet's false census membership before and after Leave does not prove cleanup; the counters and native fields are separate observations. Every field degrades on its own. |

`ability` takes an optional `on`: absent is the plain toolbar press, `on: true` / `on: false` is an idempotent level for toggles like the transponder, which `activate()` alone can only re-arm.

`netfault{mode, seconds, lossPercent, delaySeconds}` makes **this** instance stop hearing its peer, so a link drop can be reproduced when you want one instead of by freezing a JVM from outside. `mode: "discard"` reads every inbound byte off the socket and throws it away, TCP and UDP; `mode: "loss"` drops `lossPercent` of inbound datagrams and leaves TCP alone; `mode: "clear"` ends it now. `seconds` is 1-180 and the fault expires by itself. **Outbound is untouched in every mode** — this side keeps writing and the peer keeps hearing it, which is the point: the failure worth reproducing is bytes the sender's TCP stack considers delivered that the receiver never applied, which is what the reliable-delivery layer heals and what suspending the peer process does *not* produce. A symmetric outage is the verb run on both instances. Nothing refreshes the peer's inbound silence clock while a discard runs, so the link dies the ordinary way at 15 s. `status` carries a `netfault` block (`active`, `mode`, `remainingSeconds`, `discardedBytes`, `droppedDatagrams`, `armed`, `startsInSeconds`) so a fault you forgot about cannot pass for a real bug.

`delaySeconds` (0-60, default 0) **arms** the fault instead of starting it, because the tester is a human at two game windows and a fault that lands while they are still in a menu proves nothing. An armed fault exists, is reported, and drops nothing: `shouldDiscardTcp` and `shouldDropDatagram` both answer false until it flips, and `active` stays false while `armed` is true (the two are never both set; `active || armed` is "there is a fault"). The log says `Coop netfault discard armed, starts in 5 s for 40 s` when it is scheduled and the ordinary `Coop netfault discard for 40 s started` when it flips, which happens in the per-poll lifecycle step under the transport's lifecycle lock. `remainingSeconds` reads the requested duration while armed rather than the distance to `endsAtMillis`, so a 40 s fault armed 5 s out never claims to be 45 s long. `mode: "clear"` while armed cancels it and answers `{cleared: true, wasArmed: true}`, which is the only way to tell "cancelled before it bit" from "ran and dropped nothing".

The countdown is on the **HUD**, not the feed: `CoopLinkHud` draws a second line under (or above, in the bottom corners) the link readout in orange, reading `NET FAULT discard 40s IN 5` while armed and `NET FAULT discard 37s LEFT` while running, and nothing at all otherwise. Per-second writes are exactly what makes the vanilla text panel flash, which is why this is a HUD line and not a feed one. The feed still gets one line when the outage starts (`Co-op test: net fault (discard) active for 40 s.`) and one when it ends (`Co-op test: net fault ended.`), so the `feed` verb's record shows the run afterwards. The HUD reads a per-frame cached copy of the status off `CoopNetPump`, never `CoopNetService` directly, so the render pass cannot block behind a socket read.

`save{force?}` takes this instance's own vanilla autosave. That is an F5 in everything but the keypress: the engine fires `ModPlugin.beforeGameSave()` / `afterGameSave()` around `CampaignUIAPI.autosave()`, and the mod's `afterGameSave` is where `CoopSaveCheckpoint.notifyLocalGameSaved` sends the guest its `SAVE_CHECKPOINT` — so a host `save` produces the coordinated pair. `CoopSaveIndex.beginCoopAutosave()` brackets it, so the row lands in the save index tagged as an autosave. It is refused on the **guest** without `force: true`, because a guest save the host did not order is aligned with no host save and is not what a rejoin loads; and it is refused whenever a dialog is open or the campaign is not on screen, because `autosave()` is silently a no-op in both cases and a `requested: true` for a save that never happened is worse than a refusal. It runs inline on the campaign thread — the bridge dispatches inside its own `advance()` — so there is nothing to wait for.

`mark{text}` writes one `Coop MARK <text>` INFO line into this instance's log and returns the `atMillis` it was written at. Two logs from two JVMs have no shared reference point; a mark on both sides at the top of a step gives every line after it a known offset. Needs no campaign and no session, so it works at the title screen. Newlines are refused rather than stripped: a mark that silently became two lines would break the grep it exists for.

`memory{scope, key, entityId?, value?, expireDays?}` reads or writes one campaign-memory key. `scope` is `"global"` for sector memory — the `$global.` namespace rules.csv writes against — `"player"` for the player fleet's memory, or `"entity"` with an `entityId` resolved exactly the way `teleport`'s entity mode resolves one. The key takes any spelling: `canScanGates`, `$canScanGates` and `$global.canScanGates` all mean sector memory's `"$canScanGates"`, because the `global.` part names *which memory*, not the key; a `global.` prefix in the other two scopes is refused rather than written to a key nobody reads. With no `value` it reads and answers `{scope, key, present, value, type}`, where `type` is the stored object's Java class; with one it writes and answers `{scope, key, before, after}`. Booleans stay booleans and strings stay strings, a number lands as the `Float` `MemoryAPI` stores (a rules comparison reads floats), and `expireDays` goes through `MemoryAPI.set(key, value, expire)`.

Both roles, reads and writes alike — this is a test harness and half its use is putting the two instances into deliberately unequal states. Every write leaves a WARN `Coop bridge memory write scope=… key=… before=… after=…` line in the log, because a flag set by hand is exactly what makes a later "desync" unexplainable an hour later. The case that forced the verb: the vanilla "Scan the Gate" option is gated on `$global.canScanGates`, which nothing but the At the Gates story chain ever sets, so without a way to set it on the host neither the flag's replication to the guest (`CoopSkeletonMutationWatcher` / `WORLD_DELTA` `GATE_ACTIVATED`) nor the guest's own scan can be exercised at all. It is an `ss_act` verb even when it reads: the MCP client's dropped-socket retry is keyed by verb name, one name cannot be both retry-safe and not, and a replayed write would report a `before` that never existed.

`addship{variantId, count?}` adds combat-ready ships to the local player fleet through the engine's fleet factory — `give`'s counterpart, and the way out of a one-ship test fleet that overloads at 200 supplies. The variant is validated against the spec store first, because `createFleetMember` substitutes a placeholder hull for an unknown id instead of refusing it. `count` defaults to 1 and is capped at 20. The fleet hash goes to the log before and after, since that hash is what makes the replicator resend the roster.

The agent side is `tools/starsector-mcp`, a Node stdio MCP server that wraps both ports into `ss_status`, `ss_dump`, `ss_diff`, `ss_act` and `ss_advance_days`. All state comparison lives there; the bridge only serializes. `ss_diff` excludes `role`, `engineId` and `lines` by default (per-instance by nature, and the diff drowns in them otherwise); its `ignore` argument replaces that list. Setup, the `.mcp.json` registration block, the port env overrides and a worked example per tool are in `tools/starsector-mcp/README.md`. It is not part of the mod jar and ships no runtime dependency into the game.

Four things are deliberately not bridge verbs: market buy/sell, officer hire, bar-offer accept, and market open/close. Each of those is on the smoke checklist because a UI listener drives it (`PlayerMarketTransaction`, the dialog close-diff that produces a hire claim, snapshot-on-open). A bridge verb would call the engine method underneath the listener, which passes whether or not the listener is still wired up, so it would green-light exactly the breakage the check exists to catch. Those four stay manual, alongside the claim race and the motion and stealth feel passes.

## Release Checklist

**The handshake compares two version strings, and `mod_info.json` is the only place either is
typed by hand.** `CoopHandshakeManifest` captures `coopBuildVersion` from
`coop.build.CoopBuildInfo.VERSION`, which `generateCoopBuildInfo` writes from `build.gradle`'s
`version` property; `build.gradle` sets that property by parsing `mod_info.json`'s `version` field at
build time, so it can't drift from it. Separately, the engine's `ModSpecAPI.getVersion()` supplies
the `version` field of the `coop` entry in `enabledMods`, and that one comes from `mod_info.json`
directly, alongside a SHA-256 of the whole `mod_info.json` text taken through `SettingsAPI.loadText`.
`CoopHandshakeDiff.compare` checks all three, and any single difference rejects the session.
`coopGitCommit` is compared too and comes from `git rev-parse --short=12 HEAD`, which has a
consequence worth stating plainly: two people who each build the mod from their own checkout will be
refused even at an identical version. A build from a modified working tree reports `<hash>-dirty`, so
it will not match a clean build of the same commit either; `dev-uncommitted` is now only what a
checkout with no git metadata at all reports. A release is one built artifact that both players
install, not a version number both players reproduce.

Steps:

1. Target the latest available Starsector build for each release, including previews. Compare
   each fork with the new game sources, check the engine hooks and campaign rules, and align
   `gameVersion`, `CoopPresenceRegistry.PINNED_VERSION` and the fork markers.
   Bump `version` in `mod_info.json`. `build.gradle` reads it automatically, so there is nothing to
   edit there. Bump `modVersion`'s `major`/`minor`/`patch` in `coop.version` to match, so Version
   Checker reports the release players actually have.
2. Update `CHANGELOG.md`. Verify every file in `docs/player/` against the code (quoted strings,
   numbers, behaviour, cross-references) and fix it in place. Update `docs/CODEBASE_MAP.md` and move
   its "Last checked" line to the new version. These docs are current instructions, not a record of
   what changed: edit wrong text and delete stale text, never append a new paragraph beside an old
   one.
   `LICENSE` (CC BY-NC 4.0 with the Fractal Softworks exception) ships in the release archive; any
   code vendored since the last release needs its own notice next to it and a line in `LICENSE`'s
   "does not cover" list.
3. Commit. The commit hash is baked into the jar and compared at connect, so build after committing,
   not before.
4. Run `scripts\build.ps1 -BaseInstallRoot $baseInstall` against that build. Confirm `jars\coop.jar`, `jars\coop-forks.jar` and
   `jars\coop-launcher.jar` all have the new timestamp; `build` depends on `forksJar` and
   `launcherJar`, so a `jar`-only run is not a release build.
5. Run `scripts\deploy-to-test-clients.ps1 -SkipBuild -TestRoot $testRoot` and start both game
   profiles. Confirm the handshake is accepted, both status
   lines read `session active`, and the host log's connection-doctor block names a tier.
6. `scripts\package-release.ps1 -BaseInstallRoot $baseInstall` writes `dist\coop-<version>.zip`. It runs step 4's build itself
   unless you pass `-SkipBuild`, and it refuses to package a dirty tree, a `build.gradle` that no
   longer reads its version from `mod_info.json`, a `coop.version` that disagrees with
   `mod_info.json`'s version, jars whose baked-in commit is not `HEAD`, or a broken classloader
   split. What it ships:
   `mod_info.json`, `jars\`, `data\`, `Coop Launcher.cmd`, `coop.version`, `LICENSE`,
   `CHANGELOG.md`, `docs\player\`. Not `build\`, not `src\`, not `forks\`, not `tools\`, not
   `tmp_ff_analysis`. The archive unpacks to a folder named `coop`, because the handshake compares
   the mod path as `mods/<folder name>`.
7. Check `jar -tf jars\coop.jar` has no `coop/rng/`, `coop/presence/`, `coop/ambient/` or `coop/storm/` entries and
   `jar -tf jars\coop-forks.jar` does. These packages belong to the system classloader only; a
   duplicate in `coop.jar` breaks the forks silently.

**Phase 30 dormancy holds in the release build; confirm it, do not strip it.** With
`-Dcoop.debug.bridge` absent the agent bridge opens no socket and writes no log line.
`CoopAgentBridge.configuredPort()` returns 0 and `createIfEnabled()` returns null, so no instance is
built at all, and `install(null)` returns before it touches the sector. The same is true for `0`, a
negative number, blank, garbage and out-of-range values. Both facts are pinned by
`src/test/java/coop/debug/CoopAgentBridgeTest.java`
(`withoutThePropertyNothingIsBuiltAndNothingBinds`, which also binds the port itself afterwards to
prove nothing took it, and `zeroAndGarbageAndOutOfRangeValuesAreAllDormant`). Both run in
`scripts\build.ps1`, so a green build is the confirmation.
