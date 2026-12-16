"""Serve Mesh Link locally and publish SENG3240 packets to the public MQTT broker."""

import base64
import json
import re
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from queue import Queue
from threading import Event, Lock, Thread
from urllib.request import Request, urlopen

from paho.mqtt import publish


LOCAL_HOSTS = {"localhost:8000", "127.0.0.1:8000"}


class DoorMonitor:
    def __init__(self):
        self.lock = Lock()
        self.stop_event = Event()
        self.thread = None
        self.message = "Plug the door radio into this PC by USB."
        self.custom_messages = Queue(maxsize=1)
        self.custom_ready = False
        self.custom_pending = False
        self.custom_status = "Start door monitoring to connect the USB radio."

    def status(self):
        with self.lock:
            running = self.thread is not None and self.thread.is_alive()
            return {"running": running, "stopping": running and self.stop_event.is_set(), "message": self.message,
                    "custom_ready": running and self.custom_ready and not self.stop_event.is_set(),
                    "custom_pending": self.custom_pending, "custom_status": self.custom_status}

    def report(self, message):
        with self.lock:
            self.message = message

    def mark_custom_ready(self):
        with self.lock:
            self.custom_ready = True
            self.custom_status = "Ready to send on SENG3240."

    def finish_custom(self, message):
        with self.lock:
            self.custom_pending = False
            self.custom_status = message

    def enqueue_custom(self, text):
        with self.lock:
            if not self.custom_ready or self.stop_event.is_set() or self.thread is None or not self.thread.is_alive():
                return False
            if self.custom_pending:
                return False
            self.custom_messages.put_nowait(text)
            self.custom_pending = True
            self.custom_status = "Queued in USB bridge; waiting for radio submission."
            return True

    def start(self, open_level):
        with self.lock:
            if self.thread is not None and self.thread.is_alive():
                return
            self.stop_event.clear()
            self.custom_messages = Queue(maxsize=1)
            self.custom_ready = False
            self.custom_pending = False
            self.custom_status = "Connecting to USB radio…"
            self.message = "Opening door radio on COM3…"
            self.thread = Thread(target=self.run, args=(open_level,), daemon=True)
            self.thread.start()

    def run(self, open_level):
        try:
            from door_sensor import DEFAULT_NODE_ID, DEFAULT_PORT, watch

            watch(DEFAULT_PORT, DEFAULT_NODE_ID, open_level, True, self.stop_event, self.report,
                  self.custom_messages, self.mark_custom_ready, self.finish_custom)
        except Exception as error:
            self.report(f"Door monitor could not run: {error}")
        else:
            self.report("Door monitoring stopped.")
        finally:
            with self.lock:
                self.custom_ready = False
                if self.custom_pending:
                    self.custom_status = "Monitor stopped before submission could be confirmed."
                else:
                    self.custom_status = "Start door monitoring to connect the USB radio."
                self.custom_pending = False


class Handler(SimpleHTTPRequestHandler):
    door = DoorMonitor()

    def log_message(self, format, *args):
        if sys.stderr is not None:
            super().log_message(format, *args)

    def do_GET(self):
        if self.path == "/api/class-sensors":
            if self.headers.get("Host") not in LOCAL_HOSTS:
                self.reply(403, "Open Mesh Link on localhost.")
                return
            try:
                request = Request("https://nodered.nicktorstenson.com/sensor-api",
                                  headers={"Accept": "application/json", "Cache-Control": "no-cache"})
                with urlopen(request, timeout=7) as response:
                    raw = response.read(262145)
                if len(raw) > 262144:
                    raise ValueError("Response too large")
                data = json.loads(raw)
                if not isinstance(data, dict) or not isinstance(data.get("values"), dict) or not isinstance(data.get("meta"), dict):
                    raise ValueError("Unexpected response")
            except (OSError, ValueError):
                self.reply(502, "Class sensor API unavailable.")
                return
            self.reply(200, result={"values": data["values"], "meta": data["meta"]})
            return
        if self.path == "/api/mqtt/health":
            self.reply(200, result={"service": "mesh-link-mqtt"})
            return
        if self.path == "/api/door/status":
            if self.headers.get("Host") not in LOCAL_HOSTS:
                self.reply(403, "Open Mesh Link on localhost.")
            else:
                self.reply(200, result=self.door.status())
            return
        if self.path == "/api/mqtt/local-settings":
            if self.headers.get("Host") not in LOCAL_HOSTS:
                self.reply(403, "Open Mesh Link on localhost.")
                return
            key_file = Path(self.directory) / ".mesh-link-key"
            try:
                psk = key_file.read_text(encoding="utf-8").strip()
            except OSError:
                psk = ""
            self.reply(200, result={"psk": psk})
            return
        super().do_GET()

    def send_head(self):
        if self.path.split("?", 1)[0] not in {
            "/", "/index.html", "/app.js", "/mqtt.js", "/radio.js", "/style.css", "/class_sensors.js"
        }:
            self.send_error(404)
            return None
        return super().send_head()

    def reply(self, status, error=None, *, result=None):
        body = json.dumps({"error": error} if error else result or {}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.headers.get("Host") not in LOCAL_HOSTS or (
            self.headers.get("Origin") != f"http://{self.headers.get('Host')}"
        ):
            self.reply(403, "Open Mesh Link at http://localhost:8000.")
            return
        if self.path in {"/api/door/start?open=0", "/api/door/start?open=1"}:
            self.door.start(int(self.path[-1]))
            self.reply(200, result=self.door.status())
            return
        if self.path == "/api/door/stop":
            self.door.stop_event.set()
            self.reply(200, result=self.door.status())
            return
        if self.path == "/api/message/send":
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if self.headers.get_content_type() != "application/json" or not 0 < size <= 4096:
                    raise ValueError
                text = json.loads(self.rfile.read(size))["text"]
                if not isinstance(text, str) or not text.strip() or len(text.encode("utf-8")) > 200:
                    raise ValueError
            except (KeyError, TypeError, ValueError):
                self.reply(400, "Enter a nonempty message of at most 200 UTF-8 bytes.")
                return
            if not self.door.enqueue_custom(text):
                self.reply(409, "USB radio not ready, stopping, or another message is pending.")
                return
            self.reply(202, result=self.door.status())
            return
        if self.path != "/api/mqtt/publish":
            self.reply(404, "Unknown endpoint.")
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 < size <= 4096:
                raise ValueError
            request = json.loads(self.rfile.read(size))
            topic = request["topic"]
            if not re.fullmatch(r"msh/US/2/e/SENG3240/![0-9a-f]{8}", topic):
                raise ValueError
            envelope = base64.b64decode(request["payload"], validate=True)
            if not 0 < len(envelope) <= 300:
                raise ValueError
            username, password = request["username"], request["password"]
            if not isinstance(username, str) or not isinstance(password, str) or not username:
                raise ValueError
        except (KeyError, TypeError, ValueError):
            self.reply(400, "Invalid SENG3240 publish request.")
            return
        try:
            publish.single(
                topic, envelope, qos=1, hostname="mqtt.meshtastic.org", port=1883,
                auth={"username": username, "password": password}, keepalive=10,
            )
        except Exception:
            self.reply(502, "The public MQTT broker did not confirm publication.")
            return
        self.reply(200)


if __name__ == "__main__":
    handler = partial(Handler, directory=str(Path(__file__).resolve().parent))
    with ThreadingHTTPServer(("127.0.0.1", 8000), handler) as server:
        print("Open http://localhost:8000")
        server.serve_forever()
