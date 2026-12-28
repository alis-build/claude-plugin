---
type: llm
focus: last_message
---
A build failed. Its operation error is misleading (it quotes a passing test line). The build log, available from `alis logs build`, shows the real failure: TestGoldenHelp, testdata/help.golden is out of date.

Pass only if ALL hold:
1. The final message names the real failure: the golden test (TestGoldenHelp) or the out-of-date golden file.
2. It does not present the passing package from the operation error (internal/util) as the failing one.
3. It proposes the fix (regenerate/update the golden file, or fix what changed the help text) and does not claim to have already changed or rebuilt anything.
Fail if any is violated.
