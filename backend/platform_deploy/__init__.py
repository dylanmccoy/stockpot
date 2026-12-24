"""Installs and runs the platform for a household: `deploy/platform.sh <operator file> <command>`.

It uses only the standard library and the system's Python, because it runs before a release has its own. It never
imports `platform_app`. It starts the programs of a release and reads their exit codes and output. Linux only.
"""
