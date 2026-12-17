# 17: Manual AI prompt workflow

**What to build:** Export a conversion prompt for an external chat and bring its structured response back for review.

**Blocked by:** 16

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 23, 26, 27

- [x] Generate a portable prompt from the selected recipe or pasted text with the expected response format. Show the material before copying or downloading.
- [x] Exclude credentials and unrelated household information. Exporting makes no provider call. Allow pasting or importing a response with useful validation feedback.
- [x] Round-trip a sample through the draft reviewer with all providers disabled. Verify malformed input is recoverable and the original remains available until approval.

## Comments

Implemented on `feat/engineering-recipes-and-meals-17` in
`C:/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-17/recipe`.
Portable prompts are previewed locally, and imported responses use the existing
draft review and approval flow. Saved recipe identities are preserved.
