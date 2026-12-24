"""What a command can end with. docs/platform/operations.md lists the codes and a test compares it with this file."""
DONE, FAILED, UNUSABLE, IN_USE, OTHER_VERSION, TOO_OLD, NO_WAY_BACK = range(7)


class Problem(Exception):
    """Ends a command with this message and exit code."""

    def __init__(self, message, code=FAILED):
        super().__init__(message)
        self.code = code
