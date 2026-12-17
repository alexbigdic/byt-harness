# Long-term memory

The agent can save durable facts with `memory_save` and retrieve them later
with `memory_search`. Retrieval is BM25 over tokenized text and tags; Chinese
text is indexed as character bigrams (记忆检索 → 记忆, 忆检, 检索) so partial
queries match. Near-duplicate memories are merged, and recent memories rank
slightly higher than old ones.

Memory lives in a JSONL file and is scoped per workspace (global memories are
shared). The CLI exposes `byt memory list|add|search|remove`.
