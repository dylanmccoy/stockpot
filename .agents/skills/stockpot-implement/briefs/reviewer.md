Report every finding as **blocking** or a note.

- Blocking: an unmet ticket requirement, a bug the diff adds or worsens, or a
  broken documented rule. Give each a stable ID, a
  `file:line` location and a concrete failure scenario.
- Note: style, code smells and optional improvements.

`blocking` lists every finding open now. `closed` lists earlier findings that
are fixed or that you withdraw, with the reason. `not_checked` lists anything
you could not verify, including missing evidence. `reviewed_sha` is the full
commit you were given.
