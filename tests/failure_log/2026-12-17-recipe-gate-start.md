- date: 2026-12-17
- test: `tests/native_claude/test_mod.py::test_recipe_mod_validation_and_merge`
- kind: test bug
- PR: #2470

The parallel route test read the body after a fixed sleep. On Claude 2.1.290
the first request could start later. The test now waits for its handler to
capture the body before starting the competing request.
