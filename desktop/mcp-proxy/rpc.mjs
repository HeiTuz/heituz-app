import { StringDecoder } from "node:string_decoder";

// Must exceed one heituz_result_files reply: up to 16 MiB raw, base64 + JSON on a single line.
const MAX_LINE_BUFFER = 64 * 1024 * 1024;

// A bad line (too long or not JSON) is reported through onError and dropped; later lines still flow.
export function createLineReader(onMessage, onError, maxBuffer = MAX_LINE_BUFFER) {
  let buffer = "";
  let discarding = false;
  const decoder = new StringDecoder("utf8");
  return (chunk) => {
    // Search only the new text: the old buffer holds no newline.
    const from = buffer.length;
    buffer += decoder.write(chunk);
    let start = 0;
    let end = buffer.indexOf("\n", from);
    while (end >= 0) {
      const line = buffer.slice(start, end).replace(/\r$/, "");
      start = end + 1;
      end = buffer.indexOf("\n", start);
      if (discarding) { discarding = false; continue; }
      if (!line.trim()) continue;
      try { onMessage(JSON.parse(line)); }
      catch (error) { onError?.(error); }
    }
    buffer = buffer.slice(start);
    if (discarding) buffer = "";
    else if (buffer.length > maxBuffer) {
      buffer = "";
      discarding = true;
      onError?.(new Error("MCP stdio line exceeded " + maxBuffer + " characters; dropped"));
    }
  };
}

export function writeMessage(stream, message) {
  stream.write(JSON.stringify(message) + "\n");
}
