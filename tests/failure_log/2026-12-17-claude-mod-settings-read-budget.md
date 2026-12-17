- date: 2026-12-17
- test: `tests/native_claude/mod_tests/orchestrator-brief.test.ts::a stalled legacy settings read routes after the five-second deadline`
- kind: caught regression
- PR: #2468

The spawn budget passed its full 10-second remainder to the legacy settings read, replacing the 5-second cap and leaving no time for routing. The hook now caps that read at 5 seconds, gives the router only the remaining budget, and skips router startup when the budget expires.
