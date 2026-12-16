import { blob, fixed, packetId, uint, utf8 } from "./radio.js";

let library;

function loadClient() {
  library ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/mqtt@5.16.1/dist/mqtt.min.js";
    script.onload = () => resolve(window.mqtt);
    script.onerror = () => {
      library = undefined;
      script.remove();
      reject(new Error("Could not load the MQTT client."));
    };
    document.head.append(script);
  });
  return library;
}

export async function publishMeshText({ endpoint, root, channel, sender, username, password, psk, packetIdentifier }, text) {
  const publicBroker = endpoint === "mqtt://mqtt.meshtastic.org:1883";
  if (!publicBroker && !/^wss?:\/\//i.test(endpoint)) {
    throw new Error("Use the prefilled public broker or enter a ws:// or wss:// broker URL.");
  }
  if (!root || !channel || /[+#\0]/.test(root) || /[\/+#\0]/.test(channel) || channel === "PKI") {
    throw new Error("Enter the MQTT root topic and a valid mesh channel name.");
  }
  if (!/^![\da-f]{8}$/i.test(sender) || /^!(00000000|ffffffff)$/i.test(sender)) {
    throw new Error("Enter a sender ID with ! followed by eight hexadecimal digits.");
  }

  const publisher = sender.toLowerCase();
  const from = Number.parseInt(publisher.slice(1), 16);
  const id = packetIdentifier ?? packetId();
  if (!Number.isInteger(id) || id < 1 || id > 0xffffffff) throw new Error("Invalid packet ID.");
  const data = Uint8Array.from([...uint(1, 1), ...blob(2, utf8.encode(text))]);
  let payload = blob(4, data);
  let channelField = [];
  if (psk || publicBroker) {
    let keyBytes;
    try {
      keyBytes = Uint8Array.from(atob(psk.trim()), byte => byte.charCodeAt(0));
    } catch {
      throw new Error("Enter the channel's Base64 shared key.");
    }
    if (keyBytes.length !== 32) throw new Error("Enter the channel's 32-byte Base64 shared key.");
    const counter = new Uint8Array(16);
    const nonce = new DataView(counter.buffer);
    nonce.setUint32(0, id, true);
    nonce.setUint32(8, from, true);
    const key = await crypto.subtle.importKey("raw", keyBytes, "AES-CTR", false, ["encrypt"]);
    const encrypted = await crypto.subtle.encrypt({ name: "AES-CTR", counter, length: 32 }, key, data);
    payload = blob(5, new Uint8Array(encrypted));
    const hash = [...utf8.encode(channel), ...keyBytes].reduce((result, byte) => result ^ byte, 0);
    channelField = uint(3, hash);
  }
  const packet = [
    ...fixed(1, from),
    ...fixed(2, 0xffffffff),
    ...channelField,
    ...payload,
    ...fixed(6, id),
  ];
  const envelope = Uint8Array.from([
    ...blob(1, packet),
    ...blob(2, utf8.encode(channel)),
    ...blob(3, utf8.encode(publisher)),
  ]);
  const topic = `${root}/2/e/${channel}/${publisher}`;
  if (publicBroker) {
    const response = await fetch("/api/mqtt/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic, payload: btoa(String.fromCharCode(...envelope)), username, password }),
    });
    if (response.status === 501 || response.status === 404) {
      throw new Error("Start the app with python mqtt_server.py to use the public broker.");
    }
    if (!response.ok) throw new Error((await response.json()).error);
    return;
  }
  const mqtt = await loadClient();
  const client = mqtt.connect(endpoint, {
    protocolVersion: 4,
    username: username || undefined,
    password: password || undefined,
    connectTimeout: 10000,
    reconnectPeriod: 0,
  });

  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = error => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      client.end(Boolean(error));
      if (error) reject(error);
      else resolve();
    };
    const timeout = setTimeout(() => finish(new Error("Timed out waiting for the MQTT broker.")), 15000);
    client.on("error", finish);
    client.once("close", () => {
      finish(new Error("The broker connection closed before publication was confirmed."));
    });
    client.once("connect", () => {
      client.publish(topic, envelope, { qos: 1, retain: false }, finish);
    });
  });
}
