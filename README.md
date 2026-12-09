# Mesh-App

Mesh Link is a static HTML, CSS, and JavaScript app that connects to a Meshtastic radio over Web Bluetooth.

## Run locally

From the repository folder, run:

```sh
python -m http.server 8000 --bind 127.0.0.1
```

Open http://localhost:8000 in a Web Bluetooth-capable browser such as desktop Chrome or Edge. If you host the app elsewhere, serve it over HTTPS.

## View channel messages in Bluefy

Open the published HTTPS page in Bluefy, connect to the radio over Bluetooth, and choose a channel to see its received messages. The Windows bridge reads the door radio's USB log and publishes sensor events.

## Report the door sensor over MQTT

For automatic updates through the app, plug the door radio into this PC by USB and open Mesh Link with the Windows launcher. Expand **Door sensor** and click **Start door monitoring**. The bridge publishes changes for `jose` to `SENG3240` while monitoring is active, even if you close the browser tab. Use **Stop door monitoring** to release COM3. The PC needs the Python packages `meshtastic`, `pyserial`, `cryptography`, and `paho-mqtt`, plus the Base64 channel key in the local `.mesh-link-key` file. The app treats sensor state 0 as open.

Connect the Meshtastic radio over USB and close any terminal or app already using its serial port. From the repo folder, run `python door_sensor.py` and move the door in both directions. The script uses COM3 and the JSON node ID `jose` by default. It prints JSON without publishing during this check.

Verify that opening prints `{"variable":"door_open","value":1}` and closing prints `{"variable":"door_open","value":0}`. If they are reversed, add `--open-level 1`. Use `--node-id your_assigned_name` if the class assigned a different ID.

After confirming the mapping, rerun with `--publish` to send encrypted SENG3240 updates using the local `.mesh-link-key` file. The watcher uses the radio's USB log because the firmware omits native Detection Sensor packets on the public broker. Press Ctrl+C to stop it.
