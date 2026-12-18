# 21: Image and cookbook import

**What to build:** Review recipe text and structure extracted from photos, screenshots and scans.

**Blocked by:** 16

**Status:** in-review

**Parent:** Engineering recipes and coordinated meals · Stories 24, 25, 26

- [x] Preview the selected source, validate supported inputs and show uncertain readings beside the original. Allow manual correction before mapping ingredients and steps.
- [x] Identify any configured processing destination before submission. Provide manual fallback for unreadable pages or unavailable recognition. Preserve source and attribution on approval.
- [x] Use controlled image fixtures for a clear recipe, a misread fraction and an unsupported file. Confirm cancellation and retry neither overwrite edits nor duplicate recipes.

## Comments

Branch `codex/engineering-recipes-and-meals-21` in `C:/Users/dylan/.codex/worktrees/engineering-recipes-and-meals-21/recipe`. Local Tesseract is optional; manual transcription works without it. Standards and Spec reviews were addressed. Backend, frontend and Chromium checks are recorded in the PR.
