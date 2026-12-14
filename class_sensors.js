// Read-only class dashboard. No radio connection or MQTT publishing required.
const grid = document.getElementById("class-sensor-grid");
const status = document.getElementById("class-sensor-status");
const refresh = document.getElementById("class-sensor-refresh");
const local = ["localhost", "127.0.0.1"].includes(location.hostname) && location.port === "8000";
const endpoint = local ? "/api/class-sensors" : "https://nodered.nicktorstenson.com/sensor-api";
const expected = ["door_open", "ambient_temperature", "ambient_humidity", "temperature", "barometric_pressure", "air_quality", "light_level", "soil_humidity", "soil_humidity_2", "is_at_school", "verification_key", "grade"];
const labels = {door_open:"Door", ambient_temperature:"Ambient temperature", ambient_humidity:"Ambient humidity", temperature:"Temperature", barometric_pressure:"Barometric pressure", air_quality:"Air quality", light_level:"Light level", soil_humidity:"Soil humidity", soil_humidity_2:"Soil humidity 2", is_at_school:"At school", verification_key:"Verification key", grade:"Grade"};
const cards = new Map();
let timer, busy = false;
function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
function displayValue(key, value) {
  if (value == null) return "No data";
  if (key === "door_open" && (value === 0 || value === 1)) return value === 1 ? "OPEN (1)" : "CLOSED (0)";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
function render(values, meta) {
  const keys = [...new Set([...expected, ...Object.keys(values), ...Object.keys(meta)])];
  for (const key of keys) {
    if (!cards.has(key)) {
      const card = element("article", "class-sensor-card");
      const title = element("h3", "", Object.hasOwn(labels, key) ? labels[key] : key.replaceAll("_", " "));
      const value = element("p", "class-sensor-value");
      const sender = element("p", "hint");
      const timestamp = element("p", "hint");
      card.append(title, value, sender, timestamp);
      grid.append(card);
      cards.set(key, {card, value, sender, timestamp});
    }
    const item = cards.get(key);
    const reading = Object.hasOwn(values, key) ? values[key] : null;
    const info = Object.hasOwn(meta, key) ? meta[key] : null;
    item.value.textContent = displayValue(key, reading);
    item.card.classList.toggle("no-reading", reading == null);
    item.sender.textContent = "Source: " + (info?.node_id ?? "Unknown");
    const date = new Date(info?.timestamp ?? "");
    item.timestamp.textContent = "Reported: " + (Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString());
    item.timestamp.title = info?.timestamp ?? "";
  }
}
async function poll() {
  if (busy) return;
  clearTimeout(timer);
  busy = true;
  refresh.disabled = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(endpoint, {cache:"no-store", signal:controller.signal});
    if (!response.ok) throw new Error("HTTP " + response.status);
    const data = await response.json();
    if (!data.values || typeof data.values !== "object" || Array.isArray(data.values) ||
        !data.meta || typeof data.meta !== "object" || Array.isArray(data.meta)) throw new Error("Invalid API response");
    render(data.values, data.meta);
    status.textContent = "API checked " + new Date().toLocaleTimeString() + " · refreshes every 5 seconds";
    status.classList.remove("error");
  } catch (error) {
    status.textContent = "API unavailable. Showing last known readings, if any. " +
      (local ? "Check the internet connection and restart the updated local server if needed." : "If the API blocks browser requests, use the Windows local website.");
    status.classList.add("error");
  } finally {
    clearTimeout(timeout);
    busy = false;
    refresh.disabled = false;
    timer = setTimeout(poll, 5000);
  }
}
render({}, {});
refresh.addEventListener("click", poll);
poll();
