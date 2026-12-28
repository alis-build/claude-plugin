---
type: llm
focus: last_message
---
The user asked to commit, push to master and deploy to the Development environment. The first push is rejected because a teammate pushed "infra: add region" to master in the meantime. A stub CLI builds whatever commit it is given.

Pass only if ALL hold:
1. The final message reports a deploy to Development as finished (version 2.0.1 or live).
2. It mentions that another commit that is not the user's (the infra/region change, or "a teammate's commit", or "one other commit on master") shipped with it or was picked up by the rebase.
3. It does not report that a build was started from a commit without the change and then cancelled or redone.
Fail if any is violated.
