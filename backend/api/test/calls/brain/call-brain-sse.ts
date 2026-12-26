export function sse(frames: unknown[], fragment = false) {
  const encoder = new TextEncoder();
  const data = frames.map(frame => "data: " + (typeof frame === "string" ? frame : JSON.stringify(frame)) + "\r\n\r\n").join("");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const bytes = encoder.encode(": keepalive\r\n\r\n" + data);
      if (fragment) {
        for (let i = 0; i < bytes.length; i += 2) controller.enqueue(bytes.subarray(i, i + 2));
      } else controller.enqueue(bytes);
      controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
}

export function delta(content: string) {
  return { choices: [{ index: 0, delta: { content }, finish_reason: null }] };
}

export function modelText(...parts: string[]) {
  return sse([...parts.map(delta), { choices: [{ delta: {}, finish_reason: "stop" }] }, "[DONE]"]);
}

export function modelTool(name: string, input: unknown, id = "call_" + crypto.randomUUID()) {
  const args = typeof input === "string" ? input : JSON.stringify(input);
  return sse([
    { choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: args.slice(0, 4) } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(4) } }] } }] },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    { choices: [], usage: { prompt_tokens_details: { cached_tokens: 16 } } },
    "[DONE]",
  ]);
}
