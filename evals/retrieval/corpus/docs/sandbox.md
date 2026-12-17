# Command sandbox

`run_command` is wrapped in an OS sandbox. On macOS we use seatbelt
(`sandbox-exec`); on Linux, bubblewrap. The sandbox allows reads of system
paths and the workspace, writes only inside the workspace, temp dirs and common
package caches, and blocks network access by default. Sensitive directories
such as ~/.ssh and ~/.aws are denied.

When no sandbox is available the tool output says so explicitly instead of
pretending to be isolated.
