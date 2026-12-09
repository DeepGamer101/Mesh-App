import { Radio, utf8 } from "./radio.js";
import { publishMeshText } from "./mqtt.js";

const byId = id => document.getElementById(id);
const connect = byId("connect");
const add = byId("add");
const target = byId("target");
const dialog = byId("channel-dialog");
const channelForm = byId("channel-form");
const channelError = byId("channel-error");
const send = byId("send");
const message = byId("message");
const mqttForm = byId("mqtt-form");
const mqttSend = mqttForm.querySelector("button");
const MAX_MESSAGE_BYTES = 200;
const MAX_HISTORY = 250;
const historyCache = new Map();
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
let radio;
let lastRadio;
let busy = false;
let mqttBusy = false;
let poll;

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
}

function updateChannelSelection() {
  for (const item of byId("channels").querySelectorAll("button")) {
    item.setAttribute("aria-pressed", item.dataset.index === target.value);
  }
  updateSendButtons();
  renderHistory();
}

function updateSendButtons() {
  const bytes = utf8.encode(message.value).length;
  const tooLong = bytes > MAX_MESSAGE_BYTES;
  const valid = Boolean(message.value.trim()) && !tooLong;
  const size = byId("message-size");
  size.textContent = `${bytes} / ${MAX_MESSAGE_BYTES} bytes`;
  size.classList.toggle("error", tooLong);
  send.disabled = !valid || busy || !radio?.device.gatt.connected || !radio.node || target.value === "";
  mqttSend.disabled = !valid || mqttBusy;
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
      direction.textContent = entry.queued === true ? "Queued by radio" : "Sent to radio";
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
  poll = connection.drain().then(() => {
    if (radio === connection) collectIncoming(connection);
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
message.addEventListener("input", updateSendButtons);
byId("compose").addEventListener("submit", async event => {
  event.preventDefault();
  if (send.disabled) return;
  const text = message.value;
  const connection = radio;
  const channel = Number(target.value);
  const name = target.selectedOptions[0].textContent;
  busy = true;
  render();
  try {
    await poll;
    const { id, queued } = await connection.sendText(channel, text);
    record(connection, { channel, direction: "sent", sender: connection.node, id, queued, time: Date.now(), text });
    status(queued
      ? `Queued by the radio for #${name}. Recipient delivery is unconfirmed.`
      : `Sent to the radio for #${name}. The radio did not confirm queuing.`);
  } catch (error) {
    status(error.message, true);
  } finally {
    if (radio?.node) collectIncoming(radio);
    busy = false;
    render();
  }
});

const mqttSender = crypto.getRandomValues(new Uint32Array(1))[0] || 1;
mqttForm.elements.namedItem("sender").value = "!" + mqttSender.toString(16).padStart(8, "0");
const mqttKey = mqttForm.elements.namedItem("psk");
fetch("/api/mqtt/local-settings").then(response => response.ok ? response.json() : {}).then(({ psk }) => {
  if (typeof psk === "string" && !mqttKey.value) mqttKey.value = psk;
}).catch(() => {
  // The static app can still accept the key manually.
});
mqttForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (mqttSend.disabled) return;
  const text = message.value;
  const settings = Object.fromEntries(new FormData(mqttForm));
  settings.endpoint = settings.endpoint.trim();
  settings.root = settings.root.trim().replace(/\/+$/, "");
  settings.channel = settings.channel.trim();
  settings.sender = settings.sender.trim();
  const feedback = byId("mqtt-status");
  mqttBusy = true;
  updateSendButtons();
  feedback.classList.remove("error");
  feedback.textContent = "Publishing to the MQTT broker…";
  try {
    await publishMeshText(settings, text);
    feedback.textContent = `Broker acknowledged publication for #${settings.channel}. Mesh delivery is unconfirmed.`;
  } catch (error) {
    feedback.classList.add("error");
    feedback.textContent = error.message;
  } finally {
    mqttBusy = false;
    updateSendButtons();
  }
});

const doorForm = byId("door-form");
const doorToggle = byId("door-toggle");
const doorLevel = byId("door-level");
const doorStatus = byId("door-status");
let doorRunning = false;
let doorRequest;

async function updateDoor(path, method) {
  try {
    const response = await fetch(path, { method, cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Open Mesh Link with the Windows launcher to monitor the door.");
    const status = await response.json();
    doorRunning = status.running;
    doorLevel.disabled = status.running;
    doorToggle.disabled = status.stopping;
    doorToggle.textContent = status.running ? "Stop door monitoring" : "Start door monitoring";
    doorStatus.textContent = status.stopping ? "Stopping door monitoring…" : status.message;
  } catch (error) {
    doorToggle.disabled = true;
    doorStatus.textContent = error.name === "TimeoutError" ? "The local bridge did not respond. Retrying…" : error.message;
  }
}

doorForm.addEventListener("submit", async event => {
  event.preventDefault();
  const pending = doorRequest;
  const request = (async () => {
    await pending;
    const action = doorRunning ? "stop" : `start?open=${doorLevel.value}`;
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
pollDoor();
setInterval(pollDoor, 1500);

render();
if (!navigator.bluetooth) status("Web Bluetooth is unavailable here. Open this app in a supported browser over HTTPS or localhost.", true);
