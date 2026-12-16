import { connect } from "cloudflare:sockets";

// A fixed-destination relay for Mesh Link, not a general TCP proxy.
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== "/mqtt") return new Response("MQTT relay OK");
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("WebSocket required", {status: 426});
    const allowed = new Set(["https://deepgamer101.github.io", "http://127.0.0.1:8000", "http://localhost:8000"]);
    if (!allowed.has(req.headers.get("Origin")))
      return new Response("Forbidden origin", {status: 403});
    if (!env.RELAY_TOKEN || url.searchParams.get("token") !== env.RELAY_TOKEN)
      return new Response("Unauthorized", {status: 401});
    if (!req.headers.get("Sec-WebSocket-Protocol")?.split(",").some(p => p.trim() === "mqtt"))
      return new Response("MQTT subprotocol required", {status: 400});

    const [client, server] = Object.values(new WebSocketPair());
    server.binaryType = "arraybuffer";
    const tcp = connect({hostname: "mqtt.meshtastic.org", port: 1883});
    const writer = tcp.writable.getWriter();
    let closed = false;
    function close(code = 1000, reason = "Relay closed") {
      if (closed) return;
      closed = true;
      try { server.close(code, reason); } catch {}
      tcp.close().catch(() => {});
    }
    server.accept();
    let chain = tcp.opened;
    chain.catch(() => close(1011, "Broker unreachable"));
    tcp.closed.catch(() => close(1011, "Broker connection failed"));
    server.addEventListener("message", event => {
      chain = chain.then(async () => {
        if (closed) return;
        const bytes = event.data instanceof ArrayBuffer ? new Uint8Array(event.data) :
          ArrayBuffer.isView(event.data) ? new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength) :
          typeof event.data?.arrayBuffer === "function" ? new Uint8Array(await event.data.arrayBuffer()) : null;
        if (!bytes || bytes.length > 65536) throw new Error("Invalid MQTT frame");
        await writer.write(bytes);
      }).catch(() => close(1011, "Broker write failed"));
    });
    server.addEventListener("close", () => close());
    server.addEventListener("error", () => close(1011, "WebSocket error"));
    tcp.readable.pipeTo(new WritableStream({
      write(chunk) { if (!closed) server.send(chunk); },
      close() { close(); }
    })).catch(() => close(1011, "Broker read failed"));
    return new Response(null, {status: 101, webSocket: client,
      headers: {"Sec-WebSocket-Protocol": "mqtt"}});
  }
};
