---
name: falsegreen
description: Find bugs that a passing test suite would miss, and add the missing tests. Use when the user asks whether their tests are any good, wants stronger tests or mutation testing, or asks what their passing tests miss. Works on npm projects that use Git.
---

# FalseGreen: what did your passing tests miss?

Use the `check_change` tool from the `falsegreen` MCP server. It copies the project to a temporary folder, runs the tests, makes one small change there, and runs them again.

## Steps

1. Read the code the user cares about and its tests. Pick logic with edges: signs, limits, empty input, rounding, dates, error paths.
2. Choose **one** small, realistic bug, such as `<` becoming `<=`, a dropped minus sign or a missing condition. Avoid changes that alter nothing a user could notice.
3. Call `check_change` with the file, the exact text to replace and the replacement.
4. Read the result:
   - `caught`: the tests already cover it. Try another place.
   - `missed`: the tests still pass. Decide whether the changed behaviour is really wrong, using the docs, types or callers. If you can't tell, ask the user.
   - `tests_already_fail` or `timed_out`: stop and tell the user. Nothing was learned about the change.
5. For a real gap, add one focused test that states the right behaviour. Then call `check_change` again with the same change. It must now say `caught`, and the failure in `output` must come from your new test.
6. Stop after about five changes unless the user wants more. Report each gap, the test you added and the changes that were already caught. Say how many you tried.

## Rules

- Never weaken, skip or delete a test, and never edit the source to make a test pass.
- If the original code itself looks wrong, report it. Do not lock the bug in with a test.
- Do not commit or push. The user decides.
- The tool runs the project's own test script, so use it only on code the user trusts.
- Do not claim the project is bug-free. You checked a few changes, not all of them.
