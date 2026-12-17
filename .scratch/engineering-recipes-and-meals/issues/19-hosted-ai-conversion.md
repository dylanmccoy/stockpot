# 19: Hosted AI conversion

**What to build:** Enable optional hosted conversion under explicit household configuration and user control.

**Blocked by:** 16

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 23, 25, 26, 27

- [x] Default hosted access to off. Require configuration and a user-initiated request with a visible destination and payload preview. Update live guidance for this narrow exception.
- [x] Keep credentials out of exported prompts, browser responses and logs. Send only the selected material. Preserve manual workflows when disabled or unavailable.
- [x] Verify with a controlled provider that opening, editing and cancelling send nothing. Test consent, invalid credentials, provider failure and retry through reviewed approval.

## Comments

- Branch: `feat/engineering-recipes-and-meals-19`
- Worktree: `C:\Users\dylan\.codex\worktrees\engineering-recipes-and-meals-19\recipe`
- Standards and Spec reviews addressed. Controlled provider tests cover consent, credential failures, cancellation and retry through approval. Browser coverage verifies the consent and retry flow.
