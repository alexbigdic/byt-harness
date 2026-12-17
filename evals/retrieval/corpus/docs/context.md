# Context and compaction

The context budget is derived from the model context window. When the
conversation grows past a threshold, older turns are replaced by a structured
summary that keeps the goal, decisions, open tasks and key files, while the
most recent messages stay verbatim.

Token usage comes from the provider when available and falls back to a local
estimate. A cumulative token budget can stop a run before a new turn.
