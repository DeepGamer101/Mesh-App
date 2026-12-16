"""Report USB door changes as SENG3240 LoRa text and encrypted MQTT."""

import argparse
import json
import re
import secrets
import sys
from datetime import datetime, timezone
from queue import Empty, Queue
from threading import Event
from time import monotonic

from meshtastic.serial_interface import SerialInterface
from pubsub import pub
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from meshtastic.protobuf import mesh_pb2, mqtt_pb2, portnums_pb2
from paho.mqtt import client as mqtt


CHANNEL = "SENG3240"
DEFAULT_PORT = "COM3"
DEFAULT_NODE_ID = "jose"
DOOR_EVENT = re.compile(r"\bmsg=Door (detected|state: [01])\x07?\s*$")


def door_state(line, open_level):
    match = DOOR_EVENT.search(line)
    if match is None:
        return None
    event = match.group(1)
    level = 1 if event == "detected" else int(event[-1])
    return level == open_level


def sensor_json(node_id, opened, timestamp=None):
    timestamp = timestamp or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return json.dumps({
        "node_id": node_id,
        "timestamp": timestamp,
        "data_packs": [{"variable": "door_open", "value": int(opened)}],
    }, separators=(",", ":"))


def encrypted_message(payload, key, sender, packet_id):
    data = mesh_pb2.Data(portnum=portnums_pb2.TEXT_MESSAGE_APP, payload=payload.encode("utf-8"))
    nonce = packet_id.to_bytes(8, "little") + sender.to_bytes(4, "little") + bytes(4)
    encryptor = Cipher(algorithms.AES(key), modes.CTR(nonce)).encryptor()
    channel_hash = 0
    for byte in CHANNEL.encode("ascii") + key:
        channel_hash ^= byte
    packet = mesh_pb2.MeshPacket(
        to=0xFFFFFFFF, id=packet_id, channel=channel_hash,
        encrypted=encryptor.update(data.SerializeToString()) + encryptor.finalize(),
    )
    setattr(packet, "from", sender)
    return mqtt_pb2.ServiceEnvelope(
        packet=packet, channel_id=CHANNEL, gateway_id=f"!{sender:08x}",
    ).SerializeToString()


def publish_mqtt(topic, envelope, stop):
    # Bound broker waits so an unavailable MQTT connection does not stop
    # subsequent LoRa transmissions. MQTT 3.1.1 works with the public broker.
    options = {"protocol": mqtt.MQTTv311}
    if hasattr(mqtt, "CallbackAPIVersion"):
        options["callback_api_version"] = mqtt.CallbackAPIVersion.VERSION2
    client = mqtt.Client(**options)
    client.username_pw_set("meshdev", "large4cats")
    client.connect_timeout = 5.0
    try:
        client.connect("mqtt.meshtastic.org", 1883, keepalive=10)
        deadline = monotonic() + 5
        while not client.is_connected():
            if stop.is_set():
                raise RuntimeError("Monitoring stopped")
            if monotonic() >= deadline or client.loop(timeout=0.2) != mqtt.MQTT_ERR_SUCCESS:
                raise RuntimeError("MQTT connection not confirmed")
        info = client.publish(topic, envelope, qos=1, retain=False)
        if info.rc != mqtt.MQTT_ERR_SUCCESS:
            raise RuntimeError(f"MQTT publish rejected: {info.rc}")
        deadline = monotonic() + 5
        while not info.is_published():
            if stop.is_set():
                raise RuntimeError("Monitoring stopped")
            if monotonic() >= deadline or client.loop(timeout=0.2) != mqtt.MQTT_ERR_SUCCESS:
                raise RuntimeError("MQTT acknowledgement not received")
    finally:
        client.disconnect()


def watch(port, node_id, open_level, publish_updates, stop, report,
          custom_messages=None, custom_ready=None, custom_result=None):
    events = Queue()
    last_state = None
    radio = None

    def on_log(line, interface):
        if stop.is_set() or (radio is not None and interface is not radio):
            return
        opened = door_state(line, open_level)
        if opened is not None:
            events.put((opened, datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")))

    pub.subscribe(on_log, "meshtastic.log.line")
    try:
        report(f"Connecting to {port}...")
        radio = SerialInterface(devPath=port, timeout=20)
        sender = radio.myInfo.my_node_num
        channels = [ch for ch in radio.localNode.channels
                    if ch.role != 0 and ch.settings.name == CHANNEL]
        if len(channels) != 1:
            raise ValueError("Configure exactly one active SENG3240 channel on the radio.")
        channel = channels[0]
        key = bytes(channel.settings.psk)
        topic = f"msh/US/2/e/{CHANNEL}/!{sender:08x}"
        mqtt_available = len(key) == 32
        mode = "LoRa + MQTT" if publish_updates and mqtt_available else "LoRa only" if publish_updates else "preview only"
        report(f"Connected !{sender:08x}, {CHANNEL}, channel {channel.index}. Watching changes ({mode}).")
        if publish_updates and not mqtt_available:
            report("MQTT unavailable: SENG3240 requires a 32-byte key. LoRa monitoring continues.")
        if custom_ready is not None:
            custom_ready()
        while not stop.is_set():
            if not radio.isConnected.is_set():
                raise RuntimeError("USB radio disconnected.")
            # Use the existing radio on this worker, never a second COM3 connection.
            if custom_messages is not None:
                try:
                    text = custom_messages.get_nowait()
                except Empty:
                    pass
                else:
                    if not stop.is_set():
                        try:
                            packet = radio.sendText(text, channelIndex=channel.index, wantAck=False)
                            custom_result(f"LoRa submitted (ID {packet.id}). Remote delivery not confirmed.")
                        except Exception as error:
                            custom_result(f"Custom message submission failed: {error}")
            try:
                opened, timestamp = events.get(timeout=0.25)
            except Empty:
                continue
            if stop.is_set() or opened == last_state:
                continue
            last_state = opened
            payload = sensor_json(node_id, opened, timestamp)
            report(payload)
            if not publish_updates:
                continue
            state = "OPEN" if opened else "CLOSED"
            packet_id = None
            try:
                packet = radio.sendText(payload, channelIndex=channel.index, wantAck=False)
                packet_id = packet.id
                lora_status = f"LoRa submitted (ID {packet_id})"
            except Exception as error:
                lora_status = f"LoRa submission failed: {error}"
            report(f"Door {state}. {lora_status}.")
            if not mqtt_available or stop.is_set():
                continue
            # When LoRa succeeds, reuse its packet ID and sender for deduplication
            # at gateways. If submission failed, MQTT remains an independent path.
            if not packet_id:
                packet_id = secrets.randbelow(0xFFFFFFFF) + 1
            try:
                publish_mqtt(topic, encrypted_message(payload, key, sender, packet_id), stop)
                report(f"Door {state}. {lora_status}; MQTT broker acknowledged (ID {packet_id}).")
            except Exception as error:
                report(f"Door {state}. {lora_status}; MQTT failed: {error}.")
    finally:
        pub.unsubscribe(on_log, "meshtastic.log.line")
        if radio is not None:
            radio.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", default=DEFAULT_PORT)
    parser.add_argument("--node-id", default=DEFAULT_NODE_ID)
    parser.add_argument("--open-level", type=int, choices=(0, 1), default=0)
    parser.add_argument("--publish", action="store_true", help="Send LoRa and MQTT. Otherwise print JSON only.")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z0-9_-]{1,64}", args.node_id):
        parser.error("--node-id must be 1–64 lowercase letters, digits, underscores or hyphens.")

    try:
        watch(args.port, args.node_id, args.open_level, args.publish, Event(), lambda text: print(text, flush=True))
    except KeyboardInterrupt:
        return 0
    except Exception as error:
        print(f"Could not use {args.port}: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
