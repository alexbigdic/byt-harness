# Language servers

The `lsp` tool talks to a language server over stdio using JSON-RPC. It
supports diagnostics, definition, hover and references. Configure a server per
extension, for example `--lsp cpp=clangd` or `--lsp rs=rust-analyzer`.

Positions are 1-based in the tool interface and converted to LSP's 0-based
coordinates. Each call starts the server, initializes it, opens the file and
shuts the server down afterwards, so no state leaks between calls.
