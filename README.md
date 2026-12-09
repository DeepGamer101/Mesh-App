# Mesh-App

Mesh Link is a static HTML, CSS, and JavaScript app that connects to a Meshtastic radio over Web Bluetooth.

## Run locally

From the repository folder, run:

```sh
python -m http.server 8000 --bind 127.0.0.1
```

Open http://localhost:8000 in a Web Bluetooth-capable browser such as desktop Chrome or Edge. If you host the app elsewhere, serve it over HTTPS.

## Send and receive

1. Turn on the radio and enable Bluetooth. Select **Connect via Bluetooth**, pick the radio, and enter its pairing PIN if prompted.
2. Choose one of the radio's active channels.
3. Edit the **Message** field and select **Send to channel** to broadcast it over the selected channel.
4. Send a channel text from a second Meshtastic node on the same mesh and channel. It should appear under **Received** with the sender and time. Switching channels switches the log.

The browser stores up to 250 sent and received entries per channel. Keep the page connected to receive new messages.

## Send via MQTT

On Windows, double-click **Open Mesh Link.vbs** to start the bridge in the background and open the app. If an older static server is still using port 8000, stop it first. The launcher requires Python and Paho MQTT.

To start the bridge manually, stop the static server with Ctrl+C and run these commands from the repo folder:

```sh
python -m pip install "paho-mqtt>=2,<3"
python mqtt_server.py
```

Open http://localhost:8000. The local server relays encrypted packets to `mqtt.meshtastic.org:1883` for `msh/US/2/e/SENG3240`. The browser uses the shared key you enter to encrypt the packet and sends only the encrypted envelope to the local server.

1. In **Send via MQTT**, paste the SENG3240 Base64 key. Use your assigned sender ID if you have one. Otherwise, use the generated ID, which must differ from the receiving gateway's ID.
2. Edit the **Message** field and select **Send via MQTT**. For the sensor service, enter compact JSON, for example `{"node_id":"your_lowercase_name","timestamp":"2026-12-07T18:00:00Z","data_packs":[{"variable":"door_open","value":true}]}`. Use your actual name and current UTC timestamp.
3. Check the gateway or sensor service for delivery. The gateway needs the matching channel key, MQTT encryption, and channel Downlink. Broker acknowledgment confirms publication. The app's channel history receives through Bluetooth.

A broker with an MQTT 5 WebSocket listener can also be entered directly. For that path, supplying a shared key enables encrypted packets.

See the [Meshtastic MQTT integration docs](https://meshtastic.org/docs/software/integrations/mqtt/) for topic and gateway configuration.

## Report the door sensor over MQTT

For automatic updates through the app, plug the door radio into this PC by USB and open Mesh Link with the Windows launcher. Expand **Door sensor** and click **Start door monitoring**. The bridge publishes changes for `jose` to `SENG3240` while monitoring is active, even if you close the browser tab. Use **Stop door monitoring** to release COM3. The PC needs the Python packages `meshtastic`, `pyserial`, `cryptography`, and `paho-mqtt`.

Connect the Meshtastic radio over USB and close any terminal or app already using its serial port. From the repo folder, run `python door_sensor.py` and move the door in both directions. The script uses COM3 and the JSON node ID `jose` by default. It prints JSON without publishing during this check.

Verify that opening prints `{"variable":"door_open","value":1}` and closing prints `{"variable":"door_open","value":0}`. If they are reversed, add `--open-level 1`. Use `--node-id your_assigned_name` if the class assigned a different ID.

After confirming the mapping, rerun with `--publish` to send encrypted SENG3240 updates using the local `.mesh-link-key` file. The watcher uses the radio's USB log because the firmware omits native Detection Sensor packets on the public broker. Press Ctrl+C to stop it.
