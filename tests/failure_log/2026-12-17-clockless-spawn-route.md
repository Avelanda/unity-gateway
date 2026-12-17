- date: 2026-12-17
- test: `tests/native_claude/test_mod.py::test_mod_validation_and_event_forwarding[subagent-routing.test.ts]`
- kind: caught regression
- PR: #2468

A missing initial clock skipped model selection entirely. The mod now reserves
the maximum root wait and shares the rest between settings and selection.
A lost clock after the budget starts still ends the wait.
