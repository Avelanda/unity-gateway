- date: 2026-12-16
- test: `tests/test_cli.py::TestSubcommandRouting::test_claude_mod_route_refreshes_through_custom_oauth_client`
- kind: change detector
- PR: #2468

The spawn routing budget moved the mod route hook's refresh to the budgeted refresh child,
so the parent process no longer selects the custom OAuth client itself; the child does.
The test patched the in-process client functions, which the child bypasses, so the hook
printed no JSON. The test patches `prompt_route._refresh_token_child` and asserts the
refresh keeps its force-refresh and deadline, and the child's client selection is covered
by `tests/test_claude_prompt_budget.py::test_refresh_child_selects_the_launch_client_and_state`.
