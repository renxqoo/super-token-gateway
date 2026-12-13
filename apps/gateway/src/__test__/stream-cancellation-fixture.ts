export type BridgeCancellation = "settlement" | "queued" | "forwarded" | "committed" | "delivered";

export async function readInferenceResponse(
  response: Response,
  controller: AbortController,
  cancelResponseReader: boolean,
  cancelBridgeAt: BridgeCancellation | undefined,
  atDisconnect: Promise<void>,
  resumeUpstream: () => void,
) {
  let wire = "";
  if (cancelBridgeAt && response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      wire += decoder.decode((await reader.read()).value);
      if (cancelBridgeAt !== "settlement") resumeUpstream();
      await atDisconnect;
      if (cancelBridgeAt === "settlement" || cancelBridgeAt === "committed") await reader.cancel();
      else {
        if (cancelBridgeAt === "forwarded" || cancelBridgeAt === "delivered") {
          while (!wire.includes("answer")) {
            const chunk = await reader.read();
            if (chunk.done) break;
            wire += decoder.decode(chunk.value);
          }
        }
        controller.abort(new Error("Client disconnected at bridge"));
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          wire += decoder.decode(chunk.value);
        }
      }
    } finally {
      resumeUpstream();
      reader.releaseLock();
    }
  } else if (cancelResponseReader && response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    const read = async () => {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        wire += decoder.decode(chunk.value, { stream: true });
      }
      wire += decoder.decode();
    };
    const consumed = read();
    try {
      await Promise.race([atDisconnect, consumed]);
      await reader.cancel("downstream closed");
      await consumed;
    } finally {
      reader.releaseLock();
    }
  } else {
    wire = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await response.arrayBuffer());
  }
  return wire;
}
