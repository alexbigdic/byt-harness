/**
 * Parse a text/event-stream body into the payload of each `data:` field.
 * Multiple data lines in one event are joined with "\n", per the SSE spec.
 * Comments and non-data fields are ignored.
 */
export async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string, void, void> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = extractData(block);
        if (data !== null) yield data;
        boundary = buffer.indexOf("\n\n");
      }
    }
    buffer += decoder.decode();
    buffer = buffer.replace(/\r\n/g, "\n");
    const data = extractData(buffer);
    if (data !== null) yield data;
  } finally {
    reader.releaseLock();
  }
}

function extractData(block: string): string | null {
  const lines = block.split("\n");
  const data: string[] = [];
  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    let value = line.slice("data:".length);
    if (value.startsWith(" ")) value = value.slice(1);
    data.push(value);
  }
  return data.length > 0 ? data.join("\n") : null;
}
