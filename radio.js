// Meshtastic PhoneAPI, one protobuf envelope per GATT operation.
const SERVICE = "6ba1b218-15a8-461f-9fa8-5dcae273eafd";
const TO_RADIO = "f75c76d2-129e-4dad-a1dd-7866124401e7";
const FROM_RADIO = "2c55e69e-4993-11ed-b878-0242ac120002";
const LOG_RADIO = "5a3d6e49-06e6-4423-9944-e9de8cdf9547";
export const utf8 = new TextEncoder();
const decoder = new TextDecoder();
const fixedValue = bytes => bytes && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);

function varint(value) {
  const bytes = [];
  while (value >= 128) {
    bytes.push((value % 128) | 128);
    value = Math.floor(value / 128);
  }
  return [...bytes, value];
}

export const uint = (field, value) => [...varint(field * 8), ...varint(value)];
export const blob = (field, bytes) => [...varint(field * 8 + 2), ...varint(bytes.length), ...bytes];
export const fixed = (field, value) => [field * 8 + 5, value & 255, (value >>> 8) & 255, (value >>> 16) & 255, value >>> 24];
export const packetId = () => crypto.getRandomValues(new Uint32Array(1))[0] || 1;

function fields(bytes) {
  const values = new Map();
  let offset = 0;
  function readVarint() {
    for (let i = 0, value = 0; i < 10 && offset < bytes.length; i++) {
      const byte = bytes[offset++];
      value += (byte & 127) * 128 ** i;
      if (byte < 128) return value;
    }
    throw new Error("Invalid packet from radio.");
  }
  while (offset < bytes.length) {
    const tag = readVarint();
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    if (wire === 0) {
      values.set(field, readVarint());
      continue;
    }
    const length = wire === 2 ? readVarint() : { 1: 8, 5: 4 }[wire];
    if (!field || length === undefined || length > bytes.length - offset) {
      throw new Error("Invalid packet from radio.");
    }
    values.set(field, bytes.subarray(offset, offset + length));
    offset += length;
  }
  return values;
}

function channelFromBytes(bytes) {
  const entry = fields(bytes);
  const settings = fields(entry.get(2) ?? []);
  return {
    index: entry.get(1) ?? 0,
    role: entry.get(3) ?? 0,
    name: decoder.decode(settings.get(3)),
    key: settings.get(2) ?? new Uint8Array(),
  };
}

export class Radio {
  static pick() {
    return navigator.bluetooth.requestDevice({ filters: [{ services: [SERVICE] }] });
  }

  constructor(device) {
    this.device = device;
    this.channels = [];
    this.incoming = [];
  }

  async open() {
    const server = await this.device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE);
    this.service = service;
    this.outbox = await service.getCharacteristic(TO_RADIO);
    this.inbox = await service.getCharacteristic(FROM_RADIO);
    await this.sync();
  }

  // The stock DetectionSensor module does not copy its own mesh packets
  // to the phone API. Subscribe to the radio's separate protobuf log stream.
  async watchDoor(onEvent) {
    const characteristic = await this.service.getCharacteristic(LOG_RADIO);
    const handler = event => {
      const value = event.target.value;
      if (!value?.byteLength) return;
      let log;
      try {
        log = fields(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      } catch {
        return; // Ignore malformed/truncated notifications.
      }
      if (decoder.decode(log.get(3)) !== "DetectionSensor") return;
      const message = decoder.decode(log.get(1));
      const match = /\bmsg=Door (detected|state: [01])\x07?\s*$/.exec(message);
      if (!match) return;
      // Verified wiring: detected/1 = closed, state: 0 = open.
      onEvent(match[1] === "state: 0");
    };
    characteristic.addEventListener("characteristicvaluechanged", handler);
    try {
      await characteristic.startNotifications();
    } catch (error) {
      characteristic.removeEventListener("characteristicvaluechanged", handler);
      throw error;
    }
    return async () => {
      characteristic.removeEventListener("characteristicvaluechanged", handler);
      if (this.device.gatt.connected) await characteristic.stopNotifications();
    };
  }

  async write(bytes) {
    await this.outbox.writeValueWithResponse(Uint8Array.from(bytes));
  }

  async read() {
    const value = await this.inbox.readValue();
    if (!value.byteLength) return null;
    const response = fields(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    if (response.has(2)) {
      const packet = fields(response.get(2));
      const data = fields(packet.get(4) ?? []);
      if (fixedValue(packet.get(2)) === 0xffffffff && data.get(1) === 1 && data.has(2)) {
        const received = fixedValue(packet.get(7));
        this.incoming.push({
          channel: packet.get(3) ?? 0,
          sender: fixedValue(packet.get(1)),
          id: fixedValue(packet.get(6)),
          time: received ? received * 1000 : Date.now(),
          text: decoder.decode(data.get(2)),
        });
      }
    }
    return response;
  }

  async drain() {
    for (let count = 0; count < 24; count++) {
      if (!(await this.read())) break;
    }
  }

  takeIncoming() {
    return this.incoming.splice(0);
  }

  async sync() {
    const nonce = packetId();
    let node;
    let hopLimit = 3;
    const channels = new Map();
    await this.write(uint(3, nonce));
    const deadline = performance.now() + 18000;
    while (performance.now() < deadline) {
      const response = await this.read();
      if (!response) {
        await new Promise(resolve => setTimeout(resolve, 100));
        continue;
      }
      if (response.has(3)) node = fields(response.get(3)).get(1);
      if (response.has(5)) {
        const lora = fields(response.get(5)).get(6);
        const configured = lora && fields(lora).get(8);
        if (configured) hopLimit = Math.min(configured, 7);
      }
      if (response.has(10)) {
        const channel = channelFromBytes(response.get(10));
        channels.set(channel.index, channel);
      }
      if (response.get(7) === nonce) {
        if (!node || !channels.size) throw new Error("The radio returned incomplete channel settings.");
        for (const channel of channels.values()) {
          if (!channel.role) continue;
          const digest = await crypto.subtle.digest("SHA-256", channel.key);
          channel.fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
        }
        this.node = node;
        this.hopLimit = hopLimit;
        this.channels = [...channels.values()].sort((a, b) => a.index - b.index);
        return;
      }
    }
    throw new Error("Timed out reading channels from the radio.");
  }

  async sendPacket(destination, channel, port, payload, hopLimit = 0) {
    const data = [...uint(1, port), ...blob(2, payload)];
    const id = packetId();
    const packet = [...fixed(2, destination), ...uint(3, channel), ...blob(4, data), ...fixed(6, id)];
    if (hopLimit) packet.push(...uint(9, hopLimit));
    await this.write(blob(1, packet));
    return id;
  }

  async sendText(channel, message) {
    const id = await this.sendPacket(0xffffffff, channel, 1, utf8.encode(message), this.hopLimit);
    const deadline = performance.now() + 2000;
    while (performance.now() < deadline) {
      const response = await this.read();
      if (!response) {
        await new Promise(resolve => setTimeout(resolve, 80));
        continue;
      }
      if (!response.has(11)) continue;
      const queue = fields(response.get(11));
      if (queue.get(4) !== id) continue;
      const result = queue.get(1) ?? 0;
      if (result !== 0 && result !== 35) throw new Error(`The radio rejected the message (code ${result}).`);
      return { id, queued: true };
    }
    return { id, queued: false };
  }

  async addChannel(name, key) {
    await this.sync();
    const matches = entry => entry?.role === 2 && entry.name === name &&
      entry.key.length === key.length && entry.key.every((byte, index) => byte === key[index]);
    const existing = this.channels.find(matches);
    if (existing) return existing.index;
    const slot = this.channels.find(channel => channel.index > 0 && channel.role === 0);
    if (!slot) throw new Error("This radio has no free channel slots.");
    const settings = [...blob(2, key), ...blob(3, utf8.encode(name))];
    const channel = [...uint(1, slot.index), ...blob(2, settings), ...uint(3, 2)];
    await this.sendPacket(this.node, 0, 6, blob(33, channel));
    await this.sync();
    const saved = this.channels.find(entry => entry.index === slot.index);
    if (!matches(saved)) {
      throw new Error("The radio did not confirm the new channel.");
    }
    return saved.index;
  }
}
