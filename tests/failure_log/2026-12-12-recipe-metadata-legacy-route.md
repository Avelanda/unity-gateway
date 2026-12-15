- date: 2026-12-12
- test: `tests/native_claude/test_mod.py::test_recipe_metadata_matches_gateway_model_route`
- kind: caught regression
- PR: #0000

The managed recipe mod put `smart_router_recipe_name` in request bodies for legacy `databricks-claude-*`
models. Those requests go through gateway V2, which forwards the body to strict Anthropic Messages
validation, so users got HTTP 400 "Extra inputs are not permitted". Gateway V3, which serves UC model
names, strips the field. The mod now checks the effective per-turn route before adding attribution:
it keeps the field on UC, Auto and Model Provider Service routes, and removes it, including stale
values, on legacy routes. On the unchanged stack the legacy direct and Auto cases fail (2 failed,
3 passed). With the fix all 5 cases pass.
