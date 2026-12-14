# 17: Manual AI prompt workflow

**What to build:** Export a conversion prompt for an external chat and bring its structured response back for review.

**Blocked by:** 16

**Status:** ready-for-agent

**Parent:** Engineering recipes and coordinated meals · Stories 23, 26, 27

- [ ] Generate a portable prompt from the selected recipe or pasted text with the expected response format. Show the material before copying or downloading.
- [ ] Exclude credentials and unrelated household information. Exporting makes no provider call. Allow pasting or importing a response with useful validation feedback.
- [ ] Round-trip a sample through the draft reviewer with all providers disabled. Verify malformed input is recoverable and the original remains available until approval.
