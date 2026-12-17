- date: 2026-12-17
- test: `tests/native_claude/recipe_mod_tests/register.test.ts::late Cowork recipe initialization waits for an in-flight legacy request`
- kind: test bug
- PR: #2470

The native runs on Claude 2.1.290 and 2.1.325 failed before checking the gate because
the test callback called `$.env.set`, which the native test driver does not provide.
The product hook API is available to registered handlers, so the regression now
captures `register()`'s `env.set SMART_ROUTER_NAME` hook and invokes it with a fake
engine through the existing hook-capture pattern. No production code changed for
this harness failure.
