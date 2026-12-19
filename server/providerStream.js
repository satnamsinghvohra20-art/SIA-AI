function incompleteStream() {
  return Object.assign(new Error("Provider response interrupted before completion."), {
    code: "INCOMPLETE_STREAM",
  });
}

// OpenRouter sends one JSON payload per data line. A socket closing on
// its own is not evidence that a streamed answer finished.
async function* readProviderStream(body, { signal, idleMs = 30_000 } = {}) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  let timedOut = false;
  const cancel = () => { reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      signal?.throwIfAborted();
      const timer = setTimeout(() => { timedOut = true; cancel(); }, idleMs);
      let packet;
      try {
        packet = await reader.read();
      } catch {
        signal?.throwIfAborted();
        throw incompleteStream();
      } finally {
        clearTimeout(timer);
      }
      signal?.throwIfAborted();
      if (timedOut) throw incompleteStream();
      buffer += decoder.decode(packet.value, { stream: !packet.done });
      const lines = buffer.split("\n");
      buffer = packet.done ? "" : lines.pop();
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const data = trimmed.slice(5).trim();
        if (!data) continue;
        if (data === "[DONE]") return;
        let event;
        try {
          event = JSON.parse(data);
        } catch {
          throw incompleteStream();
        }
        const reason = event?.choices?.[0]?.finish_reason;
        if (!event || event.error || reason === "error") throw incompleteStream();
        if (reason) finished = true;
        yield event;
      }
      if (packet.done) {
        if (!finished) throw incompleteStream();
        return;
      }
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

module.exports = { readProviderStream };
