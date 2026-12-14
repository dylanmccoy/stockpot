# 20: Website recipe import

**What to build:** Preview a recipe from a website and decide what to retain before saving.

**Blocked by:** 16

**Status:** ready-for-agent

**Parent:** Engineering recipes and coordinated meals · Stories 24, 25

- [ ] Accept a public recipe URL and extract available ingredient lines, instructions and attribution. Retain source URL and original material in the review flow.
- [ ] Treat fetched material as untrusted data. Limit fetches to permitted web destinations, bound size and time, and offer manual paste when extraction fails.
- [ ] Exercise structured, incomplete, redirected and unreachable pages with fixtures. Confirm correction, rejection and approval preserve attribution and never trigger an automatic hosted request.
