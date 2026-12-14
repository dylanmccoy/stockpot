# 01: Stable ingredient and step identities

**What to build:** Edit a saved recipe without losing the identity of ingredients or instructions. Establish this behavior before attaching relationships to them.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Parent:** Engineering recipes and coordinated meals · Stories 14, 22

- [ ] Open a populated pre-feature database and edit a title-only recipe, a prose recipe and a recipe with duplicate ingredient names. Each remains readable through legacy clients.
- [ ] Move two identical occurrences, edit one and save twice. Retained rows and steps keep their own identities across reloads, even when storage replaces rows. New occurrences get distinct identities.
- [ ] Exercise create, reorder, insert and removal through authenticated requests and a real editor round trip. Failed saves leave the prior revision intact.
