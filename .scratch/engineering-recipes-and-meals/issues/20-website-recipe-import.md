# 20: Website recipe import

**What to build:** Preview a recipe from a website and decide what to retain before saving.

**Blocked by:** 16

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 24, 25

- [x] Accept a public recipe URL and extract available ingredient lines, instructions and attribution. Retain source URL and original material in the review flow.
- [x] Treat fetched material as untrusted data. Limit fetches to permitted web destinations, bound size and time, and offer manual paste when extraction fails.
- [x] Exercise structured, incomplete, redirected and unreachable pages with fixtures. Confirm correction, rejection and approval preserve attribution and never trigger an automatic hosted request.

## Comments

Implemented on `feat/engineering-recipes-and-meals-20` in `C:/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-20/recipe`. Website imports create a review draft and retain the source URL and attribution. Failed extraction offers manual paste.
