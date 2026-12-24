# 0.2.2 preview smoke test, 2026-12-24

**Both scenarios passed on Starsector 0.98.5a-RC10.** Each pair connected, advanced,
shared pause and fast-forward, saved together and reconnected after both game processes
restarted. No storm synchronization failure occurred in any of the four sessions.

## Setup

Two isolated Windows profiles ran the local 0.2.2 build with only co-op enabled. The
engine and mod jars matched the installed RC10 engine and the local build by SHA-256.
Both test profiles disabled background idling so an obscured window kept processing
frames. The games used loopback with automatic port mapping off. The native New Game
and Load Game menus handled campaign creation and loading.

| Campaign | Initial session | Cold reload | Sector entries matched | Storm generations observed |
|---|---|---|---:|---|
| Fresh RC10 | `6c483af7` | `04a18f21` | 272 | 29 → 30, then 30 → 31 |
| RC5 migration | `841ef98f` | `d2f278f3` | 281 | 14 → 16, then 16 → 17 |

Session IDs are abbreviated. The fresh pair started independently on the same seed.
The host stayed in Corvus while the guest jumped to Galatia. The host logged full-fidelity
advancement of Galatia before and after the reload.

The migration used copies of the April 18, c207 co-op 0.2.1 saves for Conrad Triton
and Frost Pillai. Neither a new-game seed nor campaign adoption was set. The native
loader warned of the mod version change. Both ships resumed in hyperspace. The April 22
RC10 saves retained the campaign ID, both player IDs and both seed representations.
The original campaign and descriptor files still matched all four pre-test hashes.

## Storm regression

The first RC10 build logged 41 storm sync failures after the fresh reload. The same
exception also appeared in the RC5 logs. The native automaton can draw its next interval
one frame after swapping grids. Previously, a poll between those events caused the next
timer update to be rejected until a later grid change.

The fixed build accepted four observed guest interval changes with unchanged generation,
grid hash and commit time. After the fresh reload, generation 31 advanced from revision
93 to 94. After the migrated reload, generation 17 advanced from revision 2022 to 2023.
Both reloads retained the preceding grid hash, generation, commit time and interval.
The host and guest agreed on those fields and the tracker count at each paused checkpoint.

## Exact timer comparisons

The ordinary campaign clocks retained small offsets. The first strict comparisons were
inconclusive. For a separate QA check, the bridge advanced only the earlier paused clock.
Both coordinated saves were made before this adjustment.

| Sample | First comparison after alignment | Exact comparison at a shared snapshot |
|---|---|---|
| Fresh reload | Passed | 799 of 799 coordinates matched at revision 121 |
| Migration | 11 timer fields differed at revision 1929 | 1,627 of 1,627 matched at revision 1930 |
| Migration reload | 4 timer fields differed at revision 2086 | 1,627 of 1,627 matched at revision 2087 |

The migration samples advanced the host clock. A clock adjustment leaves native terrain
timers untouched. The initial timer offsets matched the prior clock gaps and cleared on
the next periodic host snapshot without further alignment. The exact checks used all
coordinates in the corresponding host save's storm tracker list, including cells that
had since cleared. They did not compare every rendered storm effect.

## Other log entries and scope

The migrated host skipped a storage unlock for the missing market `market_duzahk:planet_3`.
The RC5 log already contained that warning and the game loader's missing hull entries for
`flare` and `module_hightech_decor`. Each intentional host exit produced a guest session
notice and a refused reconnect. Neither profile logged a sector rejection or a fatal error.

The local traces, per-session log copies, save hashes and comparison results are under
`tmp_ff_analysis/rc10-storm-retest/`. The remaining [P26 visual checks](P26_REMAINING_TESTS.md)
and third-party mod combinations are outside this smoke test.
