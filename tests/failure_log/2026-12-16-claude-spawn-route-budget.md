- date: 2026-12-16
- test: `tests/test_claude_smart_routing_v2.py::test_claude_spawn_route_shares_one_budget_and_drops_late_picks`
- kind: caught regression
- PR: #2468

A subagent spawn waited for token refresh, attachment resolution, and selection in series. Each
step had its own timeout, and the mod's process timeout was 35 seconds, so a spawn could wait
longer than the 20-second selection timeout. Claude, Codex, and Cowork spawns now share one
ten-second routing budget. A route that misses it falls back as a failed selection does, and a
late pick is never applied.
