# Mesh-App

Mesh Link is a static HTML, CSS, and JavaScript app that connects to a Meshtastic radio over Web Bluetooth.

## Windows: USB + LoRa + MQTT

Plug the Heltec into the PC by USB. Stop Bluefy door monitoring and close
other clients that use the radio. Install dependencies if needed:

```sh
python -m pip install meshtastic pyserial cryptography paho-mqtt
```

Double-click **Open Mesh Link.vbs**, or run `python mqtt_server.py` from
the repository directory and open http://127.0.0.1:8000. Expand **Door sensor**
and click **Start door monitoring**. The Windows bridge opens COM3 using the
Meshtastic serial API, reads the configured SENG3240 channel index and key
from the Heltec, and generates class JSON for each detected state change.
It submits the JSON over LoRa and publishes an encrypted MQTT packet to
the class broker using the same sender and packet ID when LoRa submission
succeeds. No local key file is needed for this door-monitoring path.
The bridge keeps running if the local browser tab closes. Click **Stop door
monitoring** before switching to the phone. The USB port is released after
the monitor stops.

Alternatively, run `python door_sensor.py --publish` from the repository
directory; stop with Ctrl+C. Without `--publish` the script only previews
JSON. Use `--port COM4` (or your actual port) if it is not COM3.

The status distinguishes LoRa submission and MQTT broker acknowledgement;
neither proves remote delivery by itself. If MQTT fails, LoRa is still
attempted and future detected changes are processed. MQTT attempts have
bounded network waits, and can delay queued changes during a broker outage.
If the radio is unplugged, restart the USB monitor after reconnecting.

## Switching modes

Use the Windows localhost page for USB + LoRa + MQTT. Use the published
GitHub Pages site in Bluefy for Bluetooth + LoRa. The published page cannot
access a USB connection or run the Windows Python bridge. Only run one
monitor for the same sensor at a time, even when the radio is connected to
USB for power.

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

## Live class sensor dashboard

The Live class sensors panel reads the class sensor API every five seconds
after each completed request and supports manual refresh. It displays all
known and newly discovered fields, their latest value, reporting node and
local-time timestamp. Missing readings show No data, and an API failure
leaves the last displayed readings visible with an error notice. Units are
not assumed where the API does not specify them. No radio is required.

The local Windows server proxies the fixed HTTPS class API endpoint to avoid
browser cross-origin restrictions. Restart the local server after updating.
The GitHub Pages version requests the API directly and requires the class
server to allow cross-origin requests; if blocked, use the local site.
This dashboard is read-only and does not change door monitoring or publish
MQTT messages. It shows the latest server snapshot, not every event or a
historical archive.

## Custom text messages

Enter a message (up to 200 UTF-8 bytes) and click Send message. On Windows,
start door monitoring first; the custom composer uses the same USB worker
and SENG3240 radio channel without opening COM3 twice. The door monitor
continues normally. On the hosted Bluetooth page, connect and choose a
channel; outgoing text appears in the browser's existing sent history.
Custom text is a LoRa broadcast, not a class sensor update, and is not
explicitly published to MQTT by this feature. A radio gateway could still
forward it. Submission does not confirm remote reception. The local
composer reports its latest submission status; it does not add USB text
to the Bluetooth-only channel history. No new dependencies are needed.

### Independent Bluetooth custom messaging

The custom composer defaults to Bluetooth + LoRa on both the local and hosted
website. Click Connect via Bluetooth, select an active channel (such as
SENG3240), type text and send. Door monitoring is not needed. Bluetooth
messages use the selected channel and existing sent history. On localhost,
USB + LoRa remains an optional connection choice and uses the existing USB
door worker when running. Prefer one radio connection mode at a time; stop
USB monitoring before connecting the same radio over Bluetooth if necessary.
