- date: 2026-12-17
- test: `tests/native_claude/test_mod.py::test_recipe_mod_validation_and_merge`
- kind: test bug
- PR: #2470

The native host skips a hook when its body write fails. It still delivers the
turn. The regression now checks that the write failed, the original body
survived and the next request entered without waiting for the gate deadline.
