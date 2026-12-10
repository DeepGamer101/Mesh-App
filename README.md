# Mesh-App

Mesh Link is a static HTML, CSS, and JavaScript app that connects to a Meshtastic radio over Web Bluetooth.

## Run locally

From the repository folder, run:

```sh
python -m http.server 8000 --bind 127.0.0.1
```

Open http://localhost:8000 in a Web Bluetooth-capable browser such as desktop Chrome or Edge. If you host the app elsewhere, serve it over HTTPS.

## View channel messages in Bluefy

Open the published HTTPS page in Bluefy, connect to the radio over Bluetooth, and choose a channel to see its received messages. The Windows bridge remains available for USB/MQTT monitoring.

## Report the door sensor over MQTT

For automatic updates through the app, plug the door radio into this PC by USB and open Mesh Link with the Windows launcher. Expand **Door sensor** and click **Start door monitoring**. The bridge publishes changes for `jose` to `SENG3240` while monitoring is active, even if you close the browser tab. Use **Stop door monitoring** to release COM3. The PC needs the Python packages `meshtastic`, `pyserial`, `cryptography`, and `paho-mqtt`, plus the Base64 channel key in the local `.mesh-link-key` file. The app treats sensor state 0 as open.

Connect the Meshtastic radio over USB and close any terminal or app already using its serial port. From the repo folder, run `python door_sensor.py` and move the door in both directions. The script uses COM3 and the JSON node ID `jose` by default. It prints JSON without publishing during this check.

Verify that opening prints `{"variable":"door_open","value":1}` and closing prints `{"variable":"door_open","value":0}`. If they are reversed, add `--open-level 1`. Use `--node-id your_assigned_name` if the class assigned a different ID.

After confirming the mapping, rerun with `--publish` to send encrypted SENG3240 updates using the local `.mesh-link-key` file. The watcher uses the radio's USB log because the firmware omits native Detection Sensor packets on the public broker. Press Ctrl+C to stop it.

## Phone-only door monitoring (Bluetooth + LoRa)

Open the HTTPS GitHub Pages site in Bluefy on iPhone. This mode uses the
Meshtastic Bluetooth log characteristic and does not need Python or a PC
while monitoring. The firmware and browser combination still needs a
physical test.

Configure the Heltec once, if necessary, using the Meshtastic app or CLI:
```sh
meshtastic --set network.wifi_enabled false --set bluetooth.enabled true
meshtastic --set detection_sensor.state_broadcast_secs 0 --set detection_sensor.minimum_broadcast_secs 1
meshtastic --set security.debug_log_api_enabled true
```
Keep the existing GPIO 4, pull-up, both-edge trigger, Door name and
private SENG3240 primary channel settings. The verified mapping is
`Door detected` = closed (0), `Door state: 0` = open (1).

1. Disconnect other Bluetooth clients and open Mesh Link in Bluefy.
2. Connect to the Heltec, expand Door sensor, and start monitoring.
3. Open, wait a few seconds, close, wait, and open again. The sent history
   should show three JSON messages with values 1, 0, 1 (or the opposite
   starting from an open door).
4. Leave the door unchanged for at least a minute; there should be no new
   door JSON messages. Stop monitoring when finished.

The page suppresses repeated identical events during a monitoring session,
queues transitions in order, and submits the class JSON through the radio
on SENG3240. It does not directly publish to the public MQTT broker in
phone-only mode. A compatible uplink gateway is needed if the class
database must receive the LoRa messages; broker acceptance is not guaranteed.
The radio's native Detection Sensor packets and routine mesh traffic may
still be transmitted independently. Keep Bluefy open and the phone awake;
events during disconnection or suspension can be missed, and rapid changes
inside the firmware's minimum interval can be missed. Queue confirmation
does not prove remote delivery. Do not run the USB bridge for the same
sensor at the same time, or you may generate duplicate class reports.
