- date: 2026-12-16
- test: `tests/test_cli.py::TestSubcommandRouting::test_codex_subagent_hook_takes_the_cached_token_without_a_launch_token`
- kind: change detector
- PR: #2468

The spawn routing budget moved the codex subagent hook's token lookup from the in-process
custom OAuth client to the budgeted refresh child, including the cached-token case with no
launch token. The test patched `custom_oauth.get_databricks_token`, which the child
bypasses, so the hook printed no JSON. The test patches `prompt_route._refresh_token_child`
instead and still asserts the lookup runs without a forced refresh and inside the budget.
