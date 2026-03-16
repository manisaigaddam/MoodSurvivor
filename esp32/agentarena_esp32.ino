/**
 * ╔═══════════════════════════════════════════════════════════╗
 * ║           MoodSurvivor — ESP32 Sensor Node                 ║
 * ║      DHT11 + WireGuard VPN + HMAC-SHA256 Signing          ║
 * ╚═══════════════════════════════════════════════════════════╝
 * 
 * Reads temperature & humidity from DHT11, serves signed data
 * over a WireGuard VPN tunnel. Only your VPS can access it.
 * The VPS game server fetches this data to determine
 * game mood and agent personality for MoodSurvivor.
 * 
 * ── Hardware ──────────────────────────────────────────────
 *   ESP32 DevKit V1 + DHT11 sensor
 * 
 * ── Wiring ────────────────────────────────────────────────
 *   DHT11 VCC   → ESP32 3.3V
 *   DHT11 GND   → ESP32 GND
 *   DHT11 DATA  → ESP32 GPIO 4
 *   (Most DHT11 modules have built-in pullup resistor.
 *    If using bare sensor, add 10K between VCC and DATA)
 * 
 * ── Libraries (Arduino Library Manager) ───────────────────
 *   • DHT sensor library       (by Adafruit)
 *   • Adafruit Unified Sensor  (by Adafruit)
 *   • ArduinoJson              (by Benoit Blanchon)
 *   • WireGuard-ESP32          (by ciniml)
 * 
 * ── Setup Order ───────────────────────────────────────────
 *   1. Hardware: Wire DHT11 to ESP32 (see above)
 *   2. VPS: Setup WireGuard on your VPS (see SETUP_GUIDE.md)
 *   3. Keys: Generate WireGuard + device signing keys
 *   4. Config: Fill in ALL fields in CONFIG section below
 *   5. Upload: Flash to ESP32 via Arduino IDE
 *   6. Test: From VPS run: curl http://10.0.0.2/reading
 * 
 * ── Endpoints ─────────────────────────────────────────────
 *   GET /           → HTML dashboard
 *   GET /reading    → Full signed sensor data (JSON)
 *   GET /mood       → Mood classification based on sensor data
 *   GET /health     → Device status
 *   GET /device-info → Device identity
 */

#include <WiFi.h>
#include <WebServer.h>
#include <ArduinoJson.h>
#include <WireGuard-ESP32.h>
#include <DHT.h>
#include <time.h>
#include "mbedtls/md.h"

// ═════════════════════════════════════════════════════════════
// CONFIG — EDIT ALL OF THESE BEFORE UPLOADING!
// ═════════════════════════════════════════════════════════════

// ── WiFi ──────────────────────────────────────────────────
const char* WIFI_SSID     = "YOUR_WIFI_SSID";       // Your WiFi network name
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";    // Your WiFi password

// ── WireGuard VPN ─────────────────────────────────────────
// Generate keys on your VPS: see SETUP_GUIDE.md Step 2
char private_key[]         = "YOUR_ESP32_WIREGUARD_PRIVATE_KEY";  // wg genkey output
IPAddress local_ip(10, 0, 0, 2);                                  // ESP32 VPN IP
char public_key_of_server[] = "YOUR_VPS_WIREGUARD_PUBLIC_KEY";    // VPS public key
char endpoint_address[]    = "YOUR_VPS_PUBLIC_IP";                // VPS public IP
int endpoint_port          = 51820;                               // WireGuard port

// ── Device Signing ────────────────────────────────────────
// Generate with: openssl rand -hex 32
const char* DEVICE_SIGNING_KEY = "YOUR_DEVICE_SIGNING_KEY_64_HEX_CHARS";

// ── Device Info ───────────────────────────────────────────
const char* DEVICE_NAME = "MoodSurvivor-Node-1";
const int HTTP_PORT     = 80;

// ── DHT11 Sensor ──────────────────────────────────────────
#define DHTPIN 4        // GPIO pin connected to DHT11 DATA
#define DHTTYPE DHT11   // DHT11 sensor type

// ═════════════════════════════════════════════════════════════
// OBJECTS (do not edit)
// ═════════════════════════════════════════════════════════════

DHT dht(DHTPIN, DHTTYPE);
WebServer server(HTTP_PORT);
WireGuard wg;
const int LED_PIN = 2;
unsigned long readingsCount = 0;
String deviceId = "";

// Cache sensor readings (DHT11 is slow, max 1 reading/sec)
float lastTemperature = 0;
float lastHumidity = 0;
unsigned long lastSensorRead = 0;
const unsigned long SENSOR_READ_INTERVAL = 2000; // 2 seconds

// ═════════════════════════════════════════════════════════════
// DEVICE SIGNING FUNCTIONS
// ═════════════════════════════════════════════════════════════

String sha256Hash(const char* input) {
  byte hash[32];
  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 0);
  mbedtls_md_starts(&ctx);
  mbedtls_md_update(&ctx, (const unsigned char*)input, strlen(input));
  mbedtls_md_finish(&ctx, hash);
  mbedtls_md_free(&ctx);

  String hex = "";
  for (int i = 0; i < 32; i++) {
    char buf[3];
    sprintf(buf, "%02x", hash[i]);
    hex += buf;
  }
  return hex;
}

String signData(const String& data) {
  byte hmacResult[32];
  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 1);
  mbedtls_md_hmac_starts(&ctx, (const unsigned char*)DEVICE_SIGNING_KEY, strlen(DEVICE_SIGNING_KEY));
  mbedtls_md_hmac_update(&ctx, (const unsigned char*)data.c_str(), data.length());
  mbedtls_md_hmac_finish(&ctx, hmacResult);
  mbedtls_md_free(&ctx);

  String hex = "";
  for (int i = 0; i < 32; i++) {
    char buf[3];
    sprintf(buf, "%02x", hmacResult[i]);
    hex += buf;
  }
  return hex;
}

unsigned long getUnixTimestamp() {
  time_t now;
  time(&now);
  return (unsigned long)now;
}

void initDeviceSigning() {
  deviceId = sha256Hash(DEVICE_SIGNING_KEY);
  Serial.println("✓ Device signing initialized");
  Serial.print("  Device ID: ");
  Serial.println(deviceId);
}

// ═════════════════════════════════════════════════════════════
// SENSOR READING (cached — DHT11 needs 2s between reads)
// ═════════════════════════════════════════════════════════════

void readSensor() {
  if (millis() - lastSensorRead < SENSOR_READ_INTERVAL) return;
  
  float t = dht.readTemperature();
  float h = dht.readHumidity();
  
  if (!isnan(t) && !isnan(h)) {
    lastTemperature = t;
    lastHumidity = h;
    lastSensorRead = millis();
  }
}

// ═════════════════════════════════════════════════════════════
// MOOD CLASSIFICATION (what the agent uses!)
// ═════════════════════════════════════════════════════════════

/**
 * Classifies the "room mood" based on sensor data.
 * The VPS agent fetches /mood and uses this to
 * set its game personality (aggression, caution, speed).
 * 
 * MOOD MAP:
 *   🔥 HEATED   → temp > 35°C OR humidity > 80%  → Agent: aggressive, fast, risky
 *   😎 CHILL    → temp 20-28°C AND humidity 40-60% → Agent: balanced, strategic
 *   🥶 COLD     → temp < 20°C                     → Agent: cautious, slow, defensive
 *   💧 HUMID    → humidity > 70%                   → Agent: unpredictable, chaotic
 *   🏜️ DRY      → humidity < 30%                   → Agent: focused, precise
 *   😴 SLEEPY   → temp 28-35°C AND humidity 60-70% → Agent: lazy, slow, random
 */
String getMood(float temp, float humidity) {
  if (temp > 35 || humidity > 80) return "HEATED";
  if (temp < 20) return "COLD";
  if (humidity > 70) return "HUMID";
  if (humidity < 30) return "DRY";
  if (temp > 28 && humidity > 60) return "SLEEPY";
  return "CHILL";
}

String getMoodEmoji(String mood) {
  if (mood == "HEATED") return "🔥";
  if (mood == "COLD") return "🥶";
  if (mood == "HUMID") return "💧";
  if (mood == "DRY") return "🏜️";
  if (mood == "SLEEPY") return "😴";
  return "😎";
}

// Agent personality values based on mood (0.0 to 1.0)
float getAggression(String mood) {
  if (mood == "HEATED") return 0.9;
  if (mood == "COLD") return 0.2;
  if (mood == "HUMID") return 0.6;
  if (mood == "DRY") return 0.5;
  if (mood == "SLEEPY") return 0.3;
  return 0.5; // CHILL
}

float getCaution(String mood) {
  if (mood == "HEATED") return 0.1;
  if (mood == "COLD") return 0.9;
  if (mood == "HUMID") return 0.3;
  if (mood == "DRY") return 0.7;
  if (mood == "SLEEPY") return 0.4;
  return 0.5; // CHILL
}

float getSpeed(String mood) {
  if (mood == "HEATED") return 0.9;
  if (mood == "COLD") return 0.3;
  if (mood == "HUMID") return 0.7;
  if (mood == "DRY") return 0.6;
  if (mood == "SLEEPY") return 0.2;
  return 0.5; // CHILL
}

// ═════════════════════════════════════════════════════════════
// SETUP
// ═════════════════════════════════════════════════════════════

void setup() {
  Serial.begin(115200);
  delay(1000);

  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);

  Serial.println("\n╔════════════════════════════════════╗");
  Serial.println("║  MoodSurvivor Sensor Node (DHT11) ║");
  Serial.println("║  WireGuard VPN + HMAC Signing      ║");
  Serial.println("╚════════════════════════════════════╝\n");

  dht.begin();
  Serial.println("✓ DHT11 sensor initialized (GPIO " + String(DHTPIN) + ")");

  connectToWiFi();
  syncTime();
  initDeviceSigning();
  startWireGuard();
  setupHTTPServer();

  // Initial sensor read
  delay(2000); // DHT11 needs warmup
  lastTemperature = dht.readTemperature();
  lastHumidity = dht.readHumidity();
  lastSensorRead = millis();

  if (!isnan(lastTemperature)) {
    Serial.println("✓ First reading: " + String(lastTemperature) + "°C, " + String(lastHumidity) + "%");
  } else {
    Serial.println("⚠ DHT11 initial read failed — will retry automatically");
  }

  Serial.println("\n✓ All ready! Agent can reach me at http://" + local_ip.toString());
  Serial.println("  Endpoints: /reading  /mood  /health  /device-info\n");
}

// ═════════════════════════════════════════════════════════════
// MAIN LOOP
// ═════════════════════════════════════════════════════════════

void loop() {
  server.handleClient();
  readSensor(); // Cached, only reads every 2 seconds

  // Heartbeat LED
  static unsigned long lastBlink = 0;
  if (millis() - lastBlink > 5000) {
    digitalWrite(LED_PIN, HIGH);
    delay(50);
    digitalWrite(LED_PIN, LOW);
    lastBlink = millis();
  }
}

// ═════════════════════════════════════════════════════════════
// WiFi
// ═════════════════════════════════════════════════════════════

void connectToWiFi() {
  Serial.print("Connecting to WiFi: ");
  Serial.println(WIFI_SSID);

  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  int attempts = 0;
  while (WiFi.status() != WL_CONNECTED && attempts < 30) {
    delay(500);
    Serial.print(".");
    attempts++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\n✓ WiFi connected!");
    Serial.print("  Local IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\n✗ WiFi failed! Check SSID and password.");
    while (1) { delay(1000); }
  }
}

// ═════════════════════════════════════════════════════════════
// Time Sync
// ═════════════════════════════════════════════════════════════

void syncTime() {
  Serial.println("Syncing time via NTP...");
  configTime(0, 0, "pool.ntp.org", "time.google.com");

  struct tm timeinfo;
  int attempts = 0;
  while (!getLocalTime(&timeinfo) && attempts < 10) {
    Serial.print(".");
    delay(1000);
    attempts++;
  }

  if (attempts < 10) {
    Serial.println("\n✓ Time synced: " + String(asctime(&timeinfo)));
  } else {
    Serial.println("\n⚠ Time sync failed — timestamps may be wrong");
  }
}

// ═════════════════════════════════════════════════════════════
// WireGuard VPN
// ═════════════════════════════════════════════════════════════

void startWireGuard() {
  Serial.println("Starting WireGuard VPN...");

  wg.begin(
    local_ip,
    private_key,
    endpoint_address,
    public_key_of_server,
    endpoint_port
  );

  Serial.println("✓ WireGuard started!");
  Serial.print("  VPN IP: ");
  Serial.println(local_ip);
}

// ═════════════════════════════════════════════════════════════
// HTTP Server
// ═════════════════════════════════════════════════════════════

void setupHTTPServer() {
  server.on("/", HTTP_GET, handleRoot);
  server.on("/reading", HTTP_GET, handleReading);
  server.on("/mood", HTTP_GET, handleMood);
  server.on("/health", HTTP_GET, handleHealth);
  server.on("/device-info", HTTP_GET, handleDeviceInfo);
  server.onNotFound(handleNotFound);

  server.begin();
  Serial.println("✓ HTTP server on port " + String(HTTP_PORT));
}

// ═════════════════════════════════════════════════════════════
// HANDLERS
// ═════════════════════════════════════════════════════════════

/**
 * GET / — HTML dashboard
 */
void handleRoot() {
  readSensor();
  String mood = getMood(lastTemperature, lastHumidity);
  String emoji = getMoodEmoji(mood);

  String html = "<!DOCTYPE html><html><head>";
  html += "<title>" + String(DEVICE_NAME) + "</title>";
  html += "<meta name='viewport' content='width=device-width,initial-scale=1'>";
  html += "<meta http-equiv='refresh' content='5'>";
  html += "<style>";
  html += "body{font-family:system-ui;padding:20px;background:#0f0f23;color:#e0e0e0;max-width:600px;margin:0 auto;}";
  html += "h1{color:#7dd3fc;font-size:1.5em;}";
  html += ".card{background:#1a1a3e;padding:16px;border-radius:12px;margin:12px 0;border:1px solid #2a2a5e;}";
  html += ".card h3{margin:0 0 10px 0;color:#93c5fd;}";
  html += ".val{font-size:1.3em;font-weight:bold;color:#f0f0f0;}";
  html += ".mood{font-size:2em;text-align:center;padding:20px;}";
  html += ".mono{font-family:monospace;font-size:11px;word-break:break-all;color:#86efac;background:#0d1117;padding:6px;border-radius:6px;}";
  html += "</style></head><body>";

  html += "<h1>🎮 " + String(DEVICE_NAME) + "</h1>";

  html += "<div class='card'><div class='mood'>" + emoji + " " + mood + "</div></div>";

  html += "<div class='card'><h3>🌡️ Sensor Data</h3>";
  html += "<p>Temperature: <span class='val'>" + String(lastTemperature, 1) + " °C</span></p>";
  html += "<p>Humidity: <span class='val'>" + String(lastHumidity, 1) + " %</span></p></div>";

  html += "<div class='card'><h3>🤖 Agent Personality</h3>";
  html += "<p>Aggression: <span class='val'>" + String(getAggression(mood), 2) + "</span></p>";
  html += "<p>Caution: <span class='val'>" + String(getCaution(mood), 2) + "</span></p>";
  html += "<p>Speed: <span class='val'>" + String(getSpeed(mood), 2) + "</span></p></div>";

  html += "<div class='card'><h3>🔑 Device</h3>";
  html += "<p class='mono'>" + deviceId.substring(0, 16) + "...</p>";
  html += "<p>Readings: " + String(readingsCount) + " | Uptime: " + String(millis() / 1000) + "s</p></div>";

  html += "</body></html>";
  server.send(200, "text/html", html);
}

/**
 * GET /reading — Full signed sensor reading (agent fetches this)
 */
void handleReading() {
  digitalWrite(LED_PIN, HIGH);
  readSensor();

  unsigned long timestamp = getUnixTimestamp();
  String mood = getMood(lastTemperature, lastHumidity);

  StaticJsonDocument<512> doc;
  doc["device_id"] = deviceId;
  doc["device_name"] = DEVICE_NAME;
  doc["timestamp"] = timestamp;

  JsonObject data = doc.createNestedObject("data");
  
  JsonObject temp = data.createNestedObject("temperature");
  temp["value"] = lastTemperature;
  temp["unit"] = "celsius";

  JsonObject hum = data.createNestedObject("humidity");
  hum["value"] = lastHumidity;
  hum["unit"] = "percent";

  doc["mood"] = mood;

  JsonObject personality = doc.createNestedObject("personality");
  personality["aggression"] = getAggression(mood);
  personality["caution"] = getCaution(mood);
  personality["speed"] = getSpeed(mood);

  // Sign the data
  String dataStr;
  serializeJson(data, dataStr);
  String signableString = dataStr + "|" + String(timestamp) + "|" + deviceId;
  String signature = signData(signableString);

  JsonObject signing = doc.createNestedObject("signing");
  signing["method"] = "HMAC-SHA256";
  signing["signature"] = signature;
  signing["signed_payload"] = signableString;

  String response;
  serializeJson(doc, response);

  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.send(200, "application/json", response);

  readingsCount++;
  Serial.println("📊 Reading #" + String(readingsCount) + " | " + String(lastTemperature, 1) + "°C " + String(lastHumidity, 1) + "% | Mood: " + mood);

  digitalWrite(LED_PIN, LOW);
}

/**
 * GET /mood — Quick mood endpoint (lightweight, for frequent polling)
 */
void handleMood() {
  readSensor();
  String mood = getMood(lastTemperature, lastHumidity);

  StaticJsonDocument<256> doc;
  doc["mood"] = mood;
  doc["emoji"] = getMoodEmoji(mood);
  doc["temperature"] = lastTemperature;
  doc["humidity"] = lastHumidity;
  doc["personality"]["aggression"] = getAggression(mood);
  doc["personality"]["caution"] = getCaution(mood);
  doc["personality"]["speed"] = getSpeed(mood);
  doc["timestamp"] = getUnixTimestamp();

  String response;
  serializeJson(doc, response);

  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.send(200, "application/json", response);
}

/**
 * GET /health — Device status
 */
void handleHealth() {
  StaticJsonDocument<256> doc;
  doc["status"] = "ok";
  doc["device_id"] = deviceId;
  doc["device_name"] = DEVICE_NAME;
  doc["sensor"] = "DHT11";
  doc["vpn"] = "wireguard";
  doc["signing"] = "HMAC-SHA256";
  doc["uptime"] = millis() / 1000;
  doc["readings"] = readingsCount;
  doc["timestamp"] = getUnixTimestamp();

  String r;
  serializeJson(doc, r);
  server.send(200, "application/json", r);
}

/**
 * GET /device-info — Device identity
 */
void handleDeviceInfo() {
  StaticJsonDocument<256> doc;
  doc["device_id"] = deviceId;
  doc["device_name"] = DEVICE_NAME;
  doc["mac_address"] = WiFi.macAddress();
  doc["sensor"] = "DHT11 (Temperature + Humidity)";
  doc["signing_method"] = "HMAC-SHA256";
  doc["vpn_ip"] = local_ip.toString();

  String r;
  serializeJson(doc, r);
  server.send(200, "application/json", r);
}

/**
 * 404 handler
 */
void handleNotFound() {
  StaticJsonDocument<128> doc;
  doc["error"] = "not_found";
  doc["available"] = "/reading /mood /health /device-info";

  String r;
  serializeJson(doc, r);
  server.send(404, "application/json", r);
}
