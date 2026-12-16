import { Radio, utf8, packetId } from "./radio.js?v=mobile-door-1";
import { publishMeshText } from "./mqtt.js?v=cloud-mqtt-1";

const byId = id => document.getElementById(id);
const connect = byId("connect");
const add = byId("add");
const target = byId("target");
const dialog = byId("channel-dialog");
const channelForm = byId("channel-form");
const channelError = byId("channel-error");
const MAX_HISTORY = 250;
const historyCache = new Map();
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
let radio;
let lastRadio;
let busy = false;
let poll;
const isLocalBridge = ["localhost", "127.0.0.1"].includes(location.hostname);
let mobileMonitor;
const relayUrl = byId("relay-url");
const relayToken = byId("relay-token");
const relayEnabled = byId("relay-enabled");
const relayStatus = byId("relay-status");
try { relayUrl.value = localStorage.getItem("mesh-link.worker-url") || ""; } catch {}
relayUrl.addEventListener("change", () => {
  try { localStorage.setItem("mesh-link.worker-url", relayUrl.value.trim()); } catch {}
});
relayEnabled.addEventListener("change", () => {
  relayStatus.textContent = relayEnabled.checked ? "Automatic phone door events will also use MQTT." : "Automatic phone door MQTT disabled.";
  renderCustom();
});
async function publishToMqtt(connection, channelIndex, text, id) {
  relayStatus.textContent = "Publishing to MQTT…";
  try {
    const channel = connection.channels.find(ch => ch.index === channelIndex && ch.role > 0);
    if (channel?.name !== "SENG3240" || channel.key.length !== 32)
      throw new Error("Select the SENG3240 channel with its 32-byte key.");
    const endpoint = new URL(relayUrl.value.trim());
    if (!["https:", "wss:"].includes(endpoint.protocol) || !endpoint.hostname.endsWith(".workers.dev") ||
        endpoint.username || endpoint.password || endpoint.port)
      throw new Error("Enter your own HTTPS workers.dev URL.");
    const token = relayToken.value.trim();
    if (!token) throw new Error("Enter the Worker relay access token.");
    endpoint.protocol = "wss:";
    endpoint.pathname = "/mqtt";
    endpoint.search = "";
    endpoint.hash = "";
    endpoint.searchParams.set("token", token);
    await publishMeshText({
      endpoint: endpoint.href, root: "msh/US", channel: channel.name,
      sender: "!" + connection.node.toString(16).padStart(8, "0"),
      username: "meshdev", password: "large4cats",
      psk: btoa(String.fromCharCode(...channel.key)), packetIdentifier: id
    }, text);
    relayStatus.textContent = "MQTT broker acknowledged (ID " + id + ").";
    return true;
  } catch (error) {
    relayStatus.textContent = "MQTT not confirmed. Check Worker URL, token, channel and internet.";
    return false;
  }
}
let usbCustomReady = false;
let usbCustomPending = false;
let customSending = false;
const customForm = byId("custom-form");
const customText = byId("custom-text");
const customSend = byId("custom-send");
const customStatus = byId("custom-status");
const customTransport = byId("custom-transport");
if (!isLocalBridge) customTransport.querySelector('option[value="usb"]').remove();
const useUsbForCustom = () => isLocalBridge && customTransport.value === "usb";
const customUsesMqtt = () => ["mqtt", "both"].includes(customTransport.value);
let latestUsbCustomStatus = "Start door monitoring to use the USB connection.";
customTransport.addEventListener("change", () => {
  customStatus.textContent = useUsbForCustom() ? latestUsbCustomStatus : customUsesMqtt() ? "Connect via Bluetooth to load SENG3240, and configure your Cloud MQTT relay." : "Connect via Bluetooth and select a channel, then send a message.";
  renderCustom();
});
function renderCustom() {
  const length = utf8.encode(customText.value).length;
  const connected = Boolean(radio?.node && radio.device.gatt.connected);
  const ready = useUsbForCustom() ? usbCustomReady && !usbCustomPending : connected && target.value !== "" && !busy;
  const selectedChannel = radio?.channels.find(ch => String(ch.index) === target.value && ch.role > 0);
  const mqttReady = !customUsesMqtt() || (selectedChannel?.name === "SENG3240" && selectedChannel.key.length === 32 && relayUrl.value.trim() && relayToken.value.trim());
  customTransport.disabled = customSending;
  customSend.disabled = customSending || !ready || !mqttReady || !customText.value.trim() || length > 200;
  byId("custom-hint").textContent = `${length}/200 UTF-8 bytes · ${customTransport.selectedOptions[0].textContent}${!mqttReady ? " · configure relay and select SENG3240" : ""}`;
}
customText.addEventListener("input", renderCustom);
relayUrl.addEventListener("input", renderCustom);
relayToken.addEventListener("input", renderCustom);
customForm.addEventListener("submit", async event => {
  event.preventDefault();
  renderCustom();
  if (customSend.disabled) return;
  const text = customText.value.trim();
  const viaUsb = useUsbForCustom();
  const mode = customTransport.value;
  customSending = true;
  if (!viaUsb) busy = true;
  render();
  customStatus.textContent = "Submitting message…";
  try {
    if (viaUsb) {
      const response = await fetch("/api/message/send", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({text}), signal: AbortSignal.timeout(5000)});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "USB submission request failed.");
      usbCustomPending = data.custom_pending;
      latestUsbCustomStatus = data.custom_status;
      customStatus.textContent = data.custom_status;
    } else {
      const connection = radio;
      const channel = Number(target.value);
      await poll;
      if (radio !== connection || !connection.device.gatt.connected) throw new Error("Radio disconnected.");
      // MQTT-only never calls sendText: Bluetooth is used only for radio settings.
      const result = mode === "mqtt" ? null : await connection.sendText(channel, text);
      const id = result?.id ?? packetId();
      let mqttAck = false;
      if (mode === "mqtt" || mode === "both") {
        mqttAck = await publishToMqtt(connection, channel, text, id);
        if (!result && !mqttAck) throw new Error("MQTT publication not confirmed.");
      }
      record(connection, {direction:"sent", channel, sender:connection.node, id, time:Date.now(), text,
        queued:result?.queued, transport:mode === "mqtt" ? "mqtt" : mqttAck ? "both" : "lora"});
      collectIncoming(connection);
      renderHistory();
      const loraStatus = result ? (result.queued ? "Queued by radio for LoRa. Remote delivery not confirmed." : "Submitted to radio; queue and remote delivery not confirmed.") : "";
      const mqttStatus = mode === "mqtt" || mode === "both" ? (mqttAck ? "MQTT broker acknowledged." : "MQTT not confirmed.") : "";
      customStatus.textContent = [loraStatus, mqttStatus].filter(Boolean).join(" ");
    }
    if (customText.value.trim() === text) customText.value = "";
  } catch (error) {
    customStatus.textContent = error.message + " Check status before retrying.";
  } finally {
    customSending = false;
    if (!viaUsb) busy = false;
    render();
  }
});

function status(text, error = false) {
  byId("status").textContent = text;
  byId("status").classList.toggle("error", error);
}

function render() {
  const connected = Boolean(radio?.device.gatt.connected && radio.node);
  const channels = lastRadio?.channels.filter(channel => channel.role > 0) ?? [];
  const selected = target.value;
  target.replaceChildren(new Option("Select a channel", ""));
  const list = byId("channels");
  list.textContent = channels.length ? "" : connected ? "No active channels." : "Connect a radio to load its channels.";

  for (const channel of channels) {
    const title = channel.name || (channel.role === 1 ? "Primary" : `Channel ${channel.index}`);
    target.add(new Option(title, String(channel.index)));
    const item = document.createElement("button");
    item.type = "button";
    item.textContent = `# ${title} · ${channel.index}`;
    item.dataset.index = String(channel.index);
    item.disabled = busy;
    item.addEventListener("click", () => {
      target.value = item.dataset.index;
      updateChannelSelection();
    });
    list.append(item);
  }
  target.value = channels.some(channel => String(channel.index) === selected)
    ? selected : (channels[0]?.index ?? "");
  target.disabled = busy || !channels.length;
  connect.disabled = busy || !navigator.bluetooth;
  add.disabled = busy || !connected || !radio.channels.some(channel => channel.index > 0 && channel.role === 0);
  connect.textContent = connected ? "Disconnect" : "Connect via Bluetooth";
  byId("dot").classList.toggle("online", connected);
  byId("device").textContent = connected ? radio.device.name || "Meshtastic radio" : busy && !radio?.node ? "Connecting…" : "Disconnected";
  updateChannelSelection();
  if (!isLocalBridge) renderMobileDoor();
}

function updateChannelSelection() {
  for (const item of byId("channels").querySelectorAll("button")) {
    item.setAttribute("aria-pressed", item.dataset.index === target.value);
  }
  renderHistory();
  renderCustom();
}

function storageKey(connection, channel) {
  return "mesh-link.history." + JSON.stringify([connection.node, channel.index, channel.name, channel.fingerprint]);
}

function reportStorageError() {
  byId("history-storage").textContent = "Browser storage is unavailable. New messages are kept until this page closes.";
}

function readHistory(key) {
  if (!historyCache.has(key)) {
    let entries = [];
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (Array.isArray(saved)) entries = saved;
    } catch {
      reportStorageError();
    }
    historyCache.set(key, entries);
  }
  return historyCache.get(key);
}

function record(connection, entry) {
  const channel = connection.channels.find(item => item.index === entry.channel && item.role > 0);
  if (!channel) return false;
  const key = storageKey(connection, channel);
  const entries = readHistory(key);
  if (entry.id && entries.some(item => item.id === entry.id && item.sender === entry.sender)) return false;
  entries.push(entry);
  if (entries.length > MAX_HISTORY) entries.shift();
  try {
    localStorage.setItem(key, JSON.stringify(entries));
  } catch {
    reportStorageError();
  }
  return true;
}

function renderHistory() {
  const channel = lastRadio?.channels.find(item => String(item.index) === target.value && item.role > 0);
  const entries = channel ? readHistory(storageKey(lastRadio, channel)) : [];
  byId("history-channel").textContent = channel ? "#" + target.selectedOptions[0].textContent : "";
  byId("history-empty").hidden = Boolean(channel);
  byId("history-sections").hidden = !channel;
  const received = byId("received-list");
  const sent = byId("sent-list");
  received.replaceChildren();
  sent.replaceChildren();
  for (const entry of [...entries].reverse()) {
    const item = document.createElement("li");
    const meta = document.createElement("div");
    meta.className = "history-meta";
    const direction = document.createElement("strong");
    if (entry.direction === "sent") {
      direction.className = "sent";
      direction.textContent = entry.transport === "mqtt" ? "MQTT broker acknowledged" : entry.transport === "both" ? "LoRa submitted + MQTT acknowledged" : entry.queued === true ? "Queued by radio" : "Sent to radio";
    } else {
      direction.textContent = entry.sender ? "Received from !" + entry.sender.toString(16).padStart(8, "0") : "Received";
    }
    const stamp = document.createElement("time");
    stamp.dateTime = new Date(entry.time).toISOString();
    stamp.textContent = dateFormat.format(entry.time);
    const body = document.createElement("p");
    body.className = "history-text";
    body.textContent = entry.text;
    meta.append(direction, stamp);
    item.append(meta, body);
    (entry.direction === "sent" ? sent : received).append(item);
  }
  received.hidden = !received.childElementCount;
  sent.hidden = !sent.childElementCount;
  byId("received-empty").hidden = !received.hidden;
  byId("sent-empty").hidden = !sent.hidden;
}

function collectIncoming(connection) {
  let total = 0;
  for (const message of connection.takeIncoming()) {
    if (message.sender === connection.node) continue;
    if (record(connection, { ...message, direction: "received" })) total++;
  }
  if (total) {
    renderHistory();
    byId("history-update").textContent = total === 1 ? "New channel message received." : total + " new channel messages received.";
  }
}

setInterval(() => {
  if (!radio?.node || !radio.device.gatt.connected || busy || poll) return;
  const connection = radio;
  poll = connection.drain().then(async () => {
    if (radio === connection) {
      collectIncoming(connection);
      await sendMobileDoorEvents(connection);
    }
  }).catch(error => {
    if (radio === connection && connection.device.gatt.connected) status("Bluetooth read failed. " + error.message, true);
  }).finally(() => {
    poll = undefined;
  });
}, 750);

connect.addEventListener("click", async () => {
  if (radio?.device.gatt.connected) {
    radio.device.gatt.disconnect();
    return;
  }
  busy = true;
  render();
  try {
    status("Select your radio in the Bluetooth picker.");
    const device = await Radio.pick();
    const connection = new Radio(device);
    radio = connection;
    device.addEventListener("gattserverdisconnected", () => {
      if (radio !== connection) return;
      radio = undefined;
      if (!isLocalBridge && mobileMonitor) {
        mobileMonitor = undefined;
        doorStatus.textContent = "Bluetooth disconnected. Monitoring stopped; reconnect and start again.";
      }
      if (dialog.open) dialog.close();
      status("Bluetooth disconnected.");
      render();
    }, { once: true });
    status("Reading channel settings…");
    await connection.open();
    if (radio === connection) {
      lastRadio = connection;
      collectIncoming(connection);
      status("Radio connected. Channels loaded.");
    }
  } catch (error) {
    const failed = radio;
    radio = undefined;
    failed?.device.gatt.disconnect();
    if (error.name === "NotFoundError" && !failed) status("No radio selected.");
    else status(error.message, true);
  } finally {
    busy = false;
    render();
  }
});

add.addEventListener("click", () => {
  channelForm.reset();
  channelError.textContent = "";
  dialog.showModal();
});
byId("close").addEventListener("click", () => dialog.close());
dialog.addEventListener("close", () => channelForm.reset());
dialog.addEventListener("cancel", event => {
  if (busy) event.preventDefault();
});

function decodeKey(input) {
  const base64 = input.trim().replaceAll("-", "+").replaceAll("_", "/");
  const key = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
  if (key.length === 16 || key.length === 32 || (key.length === 1 && key[0] >= 1 && key[0] <= 10)) return key;
  throw new Error("Invalid key length.");
}

channelForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (busy || !radio) return;
  const name = byId("channel-name").value.trim();
  if (!name || utf8.encode(name).length > 11) {
    channelError.textContent = "Enter a channel name between 1 and 11 UTF-8 bytes.";
    return;
  }
  let key;
  try {
    key = decodeKey(byId("channel-key").value);
  } catch {
    channelError.textContent = "Enter a valid Meshtastic Base64 shared key.";
    return;
  }
  busy = true;
  channelError.textContent = "Saving and verifying on the radio…";
  for (const control of channelForm.elements) control.disabled = true;
  render();
  try {
    const connection = radio;
    await poll;
    const index = await connection.addChannel(name, key);
    collectIncoming(connection);
    render();
    target.value = index;
    dialog.close();
    status(`Added #${name} to the radio.`);
  } catch (error) {
    if (dialog.open) channelError.textContent = error.message;
  } finally {
    for (const control of channelForm.elements) control.disabled = false;
    busy = false;
    render();
  }
});

target.addEventListener("change", updateChannelSelection);

const doorForm = byId("door-form");
const doorToggle = byId("door-toggle");
const doorStatus = byId("door-status");
let doorRunning = false;
let doorRequest;

async function updateDoor(path, method) {
  try {
    const response = await fetch(path, { method, cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Open Mesh Link with the Windows launcher to monitor the door.");
    const status = await response.json();
    doorRunning = status.running;
    usbCustomReady = Boolean(status.custom_ready);
    usbCustomPending = Boolean(status.custom_pending);
    latestUsbCustomStatus = status.custom_status || "Restart the updated local bridge.";
    if (useUsbForCustom() && !customSending) customStatus.textContent = latestUsbCustomStatus;
    renderCustom();
    doorToggle.disabled = status.stopping;
    doorToggle.textContent = status.running ? "Stop door monitoring" : "Start door monitoring";
    doorStatus.textContent = status.stopping ? "Stopping door monitoring…" : status.message;
  } catch (error) {
    usbCustomReady = false;
    renderCustom();
    doorToggle.disabled = true;
    doorStatus.textContent = error.name === "TimeoutError" ? "The local bridge did not respond. Retrying…" : error.message;
  }
}

doorForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (!isLocalBridge) {
    await toggleMobileDoor();
    return;
  }
  const pending = doorRequest;
  const request = (async () => {
    await pending;
    const action = doorRunning ? "stop" : "start?open=0";
    doorToggle.disabled = true;
    await updateDoor(`/api/door/${action}`, "POST");
  })();
  doorRequest = request;
  await request;
  if (doorRequest === request) doorRequest = undefined;
});
async function pollDoor() {
  if (doorRequest) return;
  const pending = updateDoor("/api/door/status", "GET");
  doorRequest = pending;
  await pending;
  if (doorRequest === pending) doorRequest = undefined;
}
if (isLocalBridge) {
  pollDoor();
  setInterval(pollDoor, 1500);
} else {
  doorStatus.textContent = "Phone mode: Bluetooth + LoRa. Connect your door radio, then start monitoring. Keep Bluefy open and the phone awake.";
}

function renderMobileDoor() {
  const connected = Boolean(radio?.node && radio.device.gatt.connected);
  const channel = radio?.channels.find(item => item.role > 0 && item.name === "SENG3240");
  doorToggle.disabled = busy || !connected || (!mobileMonitor && !channel);
  doorToggle.textContent = mobileMonitor ? "Stop door monitoring" : "Start door monitoring";
  if (connected && !channel && !mobileMonitor) {
    doorStatus.textContent = "The connected radio needs an active SENG3240 channel.";
  }
}

async function toggleMobileDoor() {
  if (busy || !radio?.node || !radio.device.gatt.connected) return;
  const connection = radio;
  busy = true;
  render();
  try {
    await poll;
    if (radio !== connection || !connection.device.gatt.connected) throw new Error("Radio disconnected.");
    if (mobileMonitor) {
      const monitor = mobileMonitor;
      mobileMonitor = undefined;
      await monitor.unsubscribe?.();
      doorStatus.textContent = "Door monitoring stopped.";
      return;
    }
    const channel = connection.channels.find(item => item.role > 0 && item.name === "SENG3240");
    if (!channel) throw new Error("SENG3240 is not configured on this radio.");
    const monitor = { connection, channel: channel.index, lastState: undefined, pending: [], count: 0 };
    mobileMonitor = monitor;
    try {
      monitor.unsubscribe = await connection.watchDoor(opened => {
        if (mobileMonitor !== monitor || radio !== connection || opened === monitor.lastState) return;
        monitor.lastState = opened;
        monitor.pending.push({
          opened,
          text: JSON.stringify({
            node_id: "jose",
            timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
            data_packs: [{ variable: "door_open", value: Number(opened) }],
          }),
          time: Date.now(),
        });
        doorStatus.textContent = "Door " + (opened ? "OPEN" : "CLOSED") + " — awaiting LoRa submission.";
      });
      if (mobileMonitor !== monitor || radio !== connection) {
        await monitor.unsubscribe();
        throw new Error("Radio disconnected.");
      }
      if (!monitor.pending.length) doorStatus.textContent = "Monitoring changes only. Move the door; keep Bluefy open.";
    } catch (error) {
      if (mobileMonitor === monitor) mobileMonitor = undefined;
      throw error;
    }
  } catch (error) {
    doorStatus.textContent = "Door monitoring: " + error.message;
  } finally {
    busy = false;
    render();
  }
}

async function sendMobileDoorEvents(connection) {
  const monitor = mobileMonitor;
  if (!monitor || monitor.connection !== connection || busy) return;
  while (mobileMonitor === monitor && radio === connection && !busy && monitor.pending.length) {
    const event = monitor.pending.shift();
    try {
      const result = await connection.sendText(monitor.channel, event.text);
      if (mobileMonitor !== monitor || radio !== connection) return;
      monitor.count++;
      record(connection, {
        direction: "sent", channel: monitor.channel, sender: connection.node,
        id: result.id, time: event.time, text: event.text, queued: result.queued,
      });
      renderHistory();
      doorStatus.textContent = "Door " + (event.opened ? "OPEN" : "CLOSED") +
        (result.queued ? " — queued for LoRa." : " — submitted; radio queue not confirmed.") +
        " Events submitted: " + monitor.count + ".";
      if (relayEnabled.checked) {
        const mqttAck = await publishToMqtt(connection, monitor.channel, event.text, result.id);
        if (mobileMonitor === monitor && radio === connection) doorStatus.textContent += mqttAck ? " MQTT broker acknowledged." : " MQTT not confirmed.";
      }
    } catch (error) {
      // Do not automatically retry an ambiguous BLE write (could duplicate an event).
      if (mobileMonitor === monitor) doorStatus.textContent = "Door event submission failed: " + error.message + ". Move the door again to send a new event.";
    }
    collectIncoming(connection);
  }
}

render();
if (!navigator.bluetooth) status("Web Bluetooth is unavailable here. Open this app in a supported browser over HTTPS or localhost.", true);
