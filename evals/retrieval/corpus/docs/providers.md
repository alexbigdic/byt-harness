# Providers

The harness speaks an OpenAI-compatible protocol by default, and also ships a
native Anthropic adapter selected with `--provider anthropic`. Messages are
translated at the boundary: system prompts are extracted, assistant tool calls
become `tool_use` blocks, tool results become `tool_result` blocks, and images
become base64 image blocks. Streaming events are normalized back into text
deltas, tool-call deltas and usage.

Transient HTTP failures (429 and 5xx) are retried with exponential backoff,
honoring Retry-After. A stream that already produced output is never replayed.
