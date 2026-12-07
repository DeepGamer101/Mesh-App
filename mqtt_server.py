"""Serve Mesh Link locally and publish SENG3240 packets to the public MQTT broker."""

import base64
import json
import re
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from paho.mqtt import publish


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        if sys.stderr is not None:
            super().log_message(format, *args)

    def do_GET(self):
        if self.path == "/api/mqtt/health":
            self.reply(200, result={"service": "mesh-link-mqtt"})
            return
        if self.path == "/api/mqtt/local-settings":
            if self.headers.get("Host") not in {"localhost:8000", "127.0.0.1:8000"}:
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
            "/", "/index.html", "/app.js", "/mqtt.js", "/radio.js", "/style.css"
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
        if self.path != "/api/mqtt/publish":
            self.reply(404, "Unknown endpoint.")
            return
        if self.headers.get("Host") not in {"localhost:8000", "127.0.0.1:8000"} or (
            self.headers.get("Origin") != f"http://{self.headers.get('Host')}"
        ):
            self.reply(403, "Open Mesh Link at http://localhost:8000.")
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
