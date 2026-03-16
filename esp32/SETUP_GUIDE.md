# MoodSurvivor — ESP32 Setup Guide

## Hardware Required
- ESP32 DevKit V1
- DHT11 Temperature + Humidity sensor
- Jumper wires

## Wiring
```
DHT11 VCC  → ESP32 3.3V
DHT11 GND  → ESP32 GND
DHT11 DATA → ESP32 GPIO 4
```

## Arduino IDE Libraries
Install via Library Manager:
1. **DHT sensor library** (by Adafruit)
2. **Adafruit Unified Sensor** (by Adafruit)
3. **ArduinoJson** (by Benoit Blanchon)
4. **WireGuard-ESP32** (by ciniml)

## VPS WireGuard Setup

### On your VPS (Ubuntu/Debian):
```bash
sudo apt update && sudo apt install wireguard -y

# Generate VPS keys
wg genkey | tee /etc/wireguard/server_private.key | wg pubkey > /etc/wireguard/server_public.key

# Generate ESP32 keys
wg genkey | tee /etc/wireguard/esp32_private.key | wg pubkey > /etc/wireguard/esp32_public.key

# Generate device signing key
openssl rand -hex 32 > /etc/wireguard/device_signing.key
```

### VPS WireGuard config (`/etc/wireguard/wg0.conf`):
```ini
[Interface]
PrivateKey = <contents of server_private.key>
Address = 10.0.0.1/24
ListenPort = 51820

[Peer]
PublicKey = <contents of esp32_public.key (wg pubkey output)>
AllowedIPs = 10.0.0.2/32
```

### Start WireGuard on VPS:
```bash
sudo wg-quick up wg0
sudo systemctl enable wg-quick@wg0
```

### Open ports (AWS Security Group):
- UDP 51820 (WireGuard)
- TCP 3000 (Game server UI)

## ESP32 Configuration

Edit `agentarena_esp32.ino` — this legacy filename is still the current firmware file.

```
WIFI_SSID          = "your_wifi"
WIFI_PASSWORD      = "your_password"
private_key        = <contents of esp32_private.key>
public_key_of_server = <contents of server_public.key>
endpoint_address   = "YOUR_VPS_PUBLIC_IP"
DEVICE_SIGNING_KEY = <contents of device_signing.key>
```

## Flash & Test

1. Open `agentarena_esp32.ino` in Arduino IDE
2. Select Board: "ESP32 Dev Module"
3. Upload
4. Open Serial Monitor (115200 baud) — check for "All ready!"
5. From VPS: `curl http://10.0.0.2/mood`

Expected response:
```json
{
  "mood": "CHILL",
  "emoji": "😎",
  "temperature": 26.5,
  "humidity": 52.0,
  "personality": {
    "aggression": 0.5,
    "caution": 0.5,
    "speed": 0.5
  }
}
```

## Endpoints on ESP32
| Endpoint | Description |
|----------|-------------|
| `GET /` | HTML dashboard (auto-refreshes) |
| `GET /reading` | Full signed sensor data (JSON) |
| `GET /mood` | Mood + personality (lightweight) |
| `GET /health` | Device status |
| `GET /device-info` | Device identity |
