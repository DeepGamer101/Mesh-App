"""Convert Meshtastic USB door events into encrypted SENG3240 updates."""

import argparse
import base64
import json
import re
import secrets
import sys
from datetime import datetime, timezone
from pathlib import Path
from threading import Event

import serial
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from meshtastic.protobuf import mesh_pb2, mqtt_pb2, portnums_pb2
from paho.mqtt import publish


CHANNEL = "SENG3240"
DEFAULT_PORT = "COM3"
DEFAULT_NODE_ID = "jose"
DOOR_EVENT = re.compile(r"\[DetectionSensor\].*\bmsg=Door (detected|state: [01])\x07?\s*$")


def door_state(line, open_level):
    match = DOOR_EVENT.search(line)
    if match is None:
        return None
    event = match.group(1)
    level = 1 if event == "detected" else int(event[-1])
    return level == open_level


def sensor_json(node_id, opened):
    timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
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


def load_key():
    try:
        key = base64.b64decode(Path(__file__).with_name(".mesh-link-key").read_text().strip(), validate=True)
        if len(key) == 32:
            return key
    except (OSError, ValueError):
        pass
    raise ValueError("Save the 32-byte Base64 channel key in the local .mesh-link-key file.")


def watch(port, node_id, open_level, key, stop, report):
    sender = secrets.randbelow(0xFFFFFFFE) + 1
    topic = f"msh/US/2/e/{CHANNEL}/!{sender:08x}"
    last_state = None
    with serial.Serial(port, 115200, timeout=1) as radio:
        report(f"Watching {port}. Move the door to report its state.")
        while not stop.is_set():
            opened = door_state(radio.readline().decode("utf-8", errors="replace"), open_level)
            if stop.is_set() or opened is None or opened == last_state:
                continue
            payload = sensor_json(node_id, opened)
            report(payload)
            if key:
                packet_id = secrets.randbelow(0xFFFFFFFF) + 1
                try:
                    publish.single(
                        topic, encrypted_message(payload, key, sender, packet_id), qos=1,
                        hostname="mqtt.meshtastic.org", port=1883, keepalive=10,
                        auth={"username": "meshdev", "password": "large4cats"},
                    )
                except (OSError, ValueError, RuntimeError) as error:
                    report(f"MQTT publish failed: {error}")
                    continue
                report(f"Door {'open' if opened else 'closed'}. Broker acknowledged publication.")
            last_state = opened


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", default=DEFAULT_PORT)
    parser.add_argument("--node-id", default=DEFAULT_NODE_ID)
    parser.add_argument("--open-level", type=int, choices=(0, 1), default=0)
    parser.add_argument("--publish", action="store_true", help="Send to MQTT. Otherwise print JSON only.")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-z0-9_-]{1,64}", args.node_id):
        parser.error("--node-id must be 1–64 lowercase letters, digits, underscores or hyphens.")

    key = None
    if args.publish:
        try:
            key = load_key()
        except ValueError as error:
            parser.error(str(error))

    try:
        watch(args.port, args.node_id, args.open_level, key, Event(), lambda text: print(text, flush=True))
    except KeyboardInterrupt:
        return 0
    except serial.SerialException as error:
        print(f"Could not use {args.port}: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
