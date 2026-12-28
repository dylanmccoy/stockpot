"""What a command can end with. docs/platform/operations.md lists the codes and a test compares it with this file."""
DONE, FAILED, UNUSABLE, IN_USE, OTHER_VERSION, TOO_OLD, NO_WAY_BACK = range(7)


class Problem(Exception):
    """Ends a command with this message and exit code."""

    def __init__(self, message, code=FAILED):
        super().__init__(message)
        self.code = code


class NotNow(Problem):
    """An update of a night does not begin after all. Nothing was stopped."""


class Unfit(Problem):
    """The commit itself does not work here. No night tries it again."""
