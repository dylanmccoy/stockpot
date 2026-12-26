# Recipe JSON is the source of truth, and lookup tables are copies

A recipe revision is saved whole, read whole and never edited, so its JSON document in SQLite owns
its content. We do not split it into tables. When a feature needs to query inside documents, it adds
a small lookup table that the same transaction fills and that can be rebuilt from the documents at any time.
Data that is not in a document, such as a tag, gets an ordinary table of its own.

The limit we plan for is 2,500 recipes and 10,000 foods. Measured there on 2026-12-26 with synthetic
recipes of five revisions each, finding the recipes that use one food by scanning the JSON took 50 ms. The
recipe library took 6.9 s, almost all of it Python checking recipes against stock, which no table layout changes.

## Considered options

- **Tables for ingredients, steps and links** — about 40 modules read the document as it is, and cook
  snapshots, comparison and export would still need the JSON.
- **All lookup tables now** — each is a second copy to keep correct, and rebuilding one for 12,500 revisions
  took under a second, so waiting costs little.
- **PostgreSQL** — indexes inside JSON and many writers, for a server to run, update and back up on each
  household PC ([ADR 0001](0001-independent-households.md)).
- **MongoDB** — fits recipes, but stock, purchases and cooking rely on foreign keys and on transactions across tables.

## Consequences

- Nothing may write a lookup table except from the document it copies.
- Look at this again if one deployment serves many households, several app servers share one database, or
  writes regularly wait for each other.
