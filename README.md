# LoRaWAN Analyzer

Real-time LoRaWAN traffic analyzer. Works with any LoRaWAN gateway on any LNS (ChirpStack, TTN, Helium, etc.) — ChirpStack unlocks additional application-level enrichment. Captures uplinks, downlinks, join requests, and TX acknowledgements via MQTT, stores everything in Postgres + TimescaleDB, and serves a web dashboard for monitoring and analysis.

![Dashboard](assets/dashboard.png)

![Live Feed](assets/live.png)

*Made-up network: every gateway, device and figure in these screenshots is invented. Map © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.*

## Features

- **Dashboard** -- gateway tabs and map, traffic charts, channel/SF distribution, duty cycle, operators, joins, device list
- **Device detail** -- per-device FCnt timeline, packet loss, RSSI/SNR trends, interval histogram, SF/frequency/gateway distributions
- **Live packet feed** -- real-time WebSocket stream with packet type, RSSI range, search, and ownership filters
- **Gateways and Devices pages** -- one card each, with its age and a flash at every packet
- **Operator identification** -- built-in LoRa Alliance NetID database (175+ operators), plus custom prefix mappings
- **Visibility filtering** -- separate "my devices" from foreign traffic using DevAddr prefix rules
- **Join request tracking** -- grouped by JoinEUI with timeline and manufacturer lookup
- **Session tracking** -- correlates join requests with subsequent data uplinks
- **Optional login** -- public by default, one or several users set in `.env`
- **Airtime calculation** -- per-packet, based on Semtech SX127x datasheet formulas
- **Duty cycle check** -- lists the devices over the limit of an EU868 sub-band ([how it counts](#duty-cycle))

## Setup

### 1. Configure

```bash
cp config.toml.example config.toml
```

Edit `config.toml` and point `mqtt.server` at your ChirpStack MQTT broker (the same one ChirpStack Gateway Bridge publishes to):

```toml
[mqtt]
server = "tcp://your-chirpstack-mqtt:1883"
username = ""
password = ""
format = "protobuf"
```

- **`server`** -- MQTT broker address
- **`format`** -- `protobuf` for ChirpStack v4 (default), `json` for v3 or JSON marshaler

**Common broker addresses (Docker):**

| ChirpStack setup | `mqtt.server` value |
|---|---|
| Same host, separate compose project | `tcp://host.docker.internal:1883` or `tcp://172.17.0.1:1883` |
| Same Docker network | `tcp://<mosquitto-container-name>:1883` |
| Remote host | `tcp://chirpstack.example.com:1883` |

If unsure, check your ChirpStack `docker-compose.yml` for the mosquitto/EMQX service name, or `chirpstack-gateway-bridge.toml` for the MQTT server address.

### 2. Start

```bash
docker compose up -d
```

| Service | Port | Description |
|---|---|---|
| `analyzer` | `15337` | Web dashboard + API |
| `postgres` | -- | Postgres + TimescaleDB (internal only) |

Packets are kept for 8 days.

Dashboard: [http://localhost:15337](http://localhost:15337)

```bash
docker compose logs -f analyzer
```

To update, the pages and the server together:

```bash
git pull && docker compose up -d --build
```

> **Upgrading from the ClickHouse version?** The old data is incompatible. Delete `data/` before starting: `rm -rf data/ && docker compose up -d`

## Configuration

### Login

By default there is no login: anyone who can reach the port sees the dashboard and its API. To put everything behind a login, set `AUTH_USERS` in a `.env` file next to `docker-compose.yml`.

Generate a random password and write it there, here for a user named `analyzer`:

```bash
echo "AUTH_USERS=analyzer:$(openssl rand -hex 16)" >> .env
chmod 600 .env
docker compose up -d
cat .env    # shows the password
```

For several users, separate them with commas:

```bash
AUTH_USERS=alice:her-password,bob:his-password
```

- All users have the same rights.
- Avoid commas, spaces and `$` in the passwords (`openssl rand -hex 16` never gives any).
- A session lasts 30 days after the last visit. Changing a password ends the sessions of that user.
- To change or remove a user, edit `.env` and run `docker compose up -d` again. Without `AUTH_USERS`, the dashboard is public again.
- Scripts can use HTTP Basic authentication: `curl -u analyzer:password http://localhost:15337/api/gateways`
- Over plain HTTP the password travels in clear: serve the analyzer over HTTPS (reverse proxy) if it is reachable from the Internet. The proxy should send `X-Forwarded-Proto`, so that the cookie is marked `Secure`.

### ChirpStack Devices

The **DevAddr** dropdown, on every page, has a **ChirpStack Devices** option. When selected, the pages switch from the packets of the gateways to the application-level MQTT stream: the devices ChirpStack knows, with their names and their applications instead of raw DevAddr labels.

The option appears once ChirpStack has sent an event, so the analyzer must be connected to the same MQTT broker as ChirpStack (the default setup). No extra config is needed.

### Custom Operators

Label your own networks by DevAddr prefix. These override the built-in NetID database:

```toml
[[operators]]
prefix = "26000000/20"          # hex DevAddr prefix / bit length
name = "My Network"
known_devices = true            # marks as "my devices" for visibility filter
color = "#3b82f6"               # dashboard color

# multiple prefixes per operator
[[operators]]
prefix = ["26011234/32", "26015678/32"]
name = "My Sensors"
known_devices = true
```

Prefix format: `AABBCCDD/N` -- the upper N bits of the DevAddr are compared. `26000000/20` matches any DevAddr starting with `0x26000...`.

Operators can also be defined without a prefix to assign a color to a ChirpStack application name. In **ChirpStack Devices** mode, the application takes the place of the operator; entries here are matched by name and used to set its color:

```toml
[[operators]]
name = "Hydrogen"
color = "#3b82f6"

[[operators]]
name = "Ozone"
color = "#a855f7"
```

The `name` must exactly match the application name as it appears in ChirpStack.

### Multiple MQTT Servers

Connect to more than one broker simultaneously. Packets from all brokers are merged into the same database:

```toml
[[mqtt_servers]]
server = "tcp://chirpstack2.example.com:1883"
format = "protobuf"

[[mqtt_servers]]
server = "tcp://chirpstack3.example.com:1883"
format = "json"
```

The primary `[mqtt]` section is always connected. Each `[[mqtt_servers]]` entry adds an additional connection.

### Gateway Names (`gateways.csv`)

Place `data/gateways.csv` (`data/` is next to `docker-compose.yml`) to give the gateways their names, groups and map coordinates. It is read at startup. A gateway is shown once it has 10 packets in the chosen time range.

```csv
id,name,alias,group,latitude,longitude
020000fffe000001,town-hall,roof mast,city,46.9480,7.4474
020000fffe000002,water-tower,,city,,
020000fffe000003,north-hill,,,,
```

| Column | Required | Description |
|--------|----------|-------------|
| `id` | yes | Gateway EUI (hex, lowercase) |
| `name` | no | Display label (falls back to raw ID if blank) |
| `alias` | no | Second label, shown with the gateway's details |
| `group` | no | Group name, for the group filter |
| `latitude` / `longitude` | no | Both required to place a map pin |

If a gateway already exists in the database, only the CSV fields that are present overwrite existing values. The file is optional: names and locations also come from ChirpStack when the gateways' metadata has them.

### Duty Cycle

The dashboard lists the devices whose airtime went over the limit of a European sub-band, the worst first; the page of a device shows every sub-band it uses. Nothing to configure. The list is hidden when there is no traffic in these sub-bands.

| Sub-band | Limit |
|---|---|
| 863–865 MHz | 0.1 % |
| 865–868 MHz | 1 % |
| 868–868.6 MHz | 1 % |
| 868.7–869.2 MHz | 0.1 % |
| 869.4–869.65 MHz | 10 % |
| 869.7–870 MHz | 1 % |

- The figure is the airtime of the device over any 60 minutes (sliding, not the clock hour), join requests and retransmissions included.
- A frame heard by several gateways counts once.
- Only what the gateways heard is counted: a device in the list went over the limit, a device that is not in it may still have done so.
- A device ChirpStack knows is followed by its DevEUI, even when it changes address or shares it. Any other device is known by its DevAddr only: two of them on the same address add up.
- Packets are dated on arrival: a gateway that stores packets and sends them all at once makes its devices look busier than they were.
- These are the general European limits. Other countries and other rules (listen before talk) are not known here.

### Hide Rules

Suppress specific traffic from the UI:

```toml
[[hide_rules]]
type = "dev_addr"               # or "join_eui"
prefix = "26000000/20"
description = "Hide my sensors"
```

Operators and hide rules can also be managed at runtime via the API.

See [`config.toml.example`](config.toml.example) for all available settings.

## API

With a [login](#login) enabled, every endpoint needs the session cookie or HTTP Basic authentication; otherwise it answers `401`.

Most endpoints accept these query parameters:

| Parameter | Description |
|---|---|
| `hours` | Time window, 24 by default. From 24 hours on, it starts on the hour. |
| `gateway_id` | One gateway only |
| `group_name` | The gateways of a group (`__none__`: those without one); `gateway_id` goes first |
| `filter_mode` | `owned` or `foreign`: the devices inside or outside `prefixes`; `chirpstack`: those ChirpStack knows |
| `prefixes` | The DevAddr ranges of `filter_mode`, comma-separated: `26000000/20,FC014C00/24` |
| `limit` | How many rows, for the lists |

`packet_count` counts receptions: a frame heard by two gateways counts twice.

### Gateways

| Endpoint | Description |
|----------|-------------|
| `GET /api/gateways` | Gateways with stats, from 10 packets on (and `gateway_id`, however quiet) |
| `GET /api/gateways/:id` | Single gateway details, over 24 hours |
| `GET /api/gateways/:id/tree` | Operators and their device counts |
| `GET /api/gateways/:id/operators` | Operators seen on gateway |
| `GET /api/gateways/:id/devices` | Devices on gateway (accepts `rssi_min`, `rssi_max`); `all` for every gateway |
| `GET /api/gateways/:id/operators/:name/devices` | Devices for a specific operator |

### Devices

| Endpoint | Description |
|----------|-------------|
| `GET /api/devices` | Devices of every gateway or of a group |
| `GET /api/devices/:devaddr` | Device activity / recent packets |
| `GET /api/devices/:devaddr/profile` | Summary stats (packet count, avg RSSI/SNR, airtime) |
| `GET /api/devices/:devaddr/fcnt-timeline` | Frame counter progression with gap detection |
| `GET /api/devices/:devaddr/intervals` | Packet interval histogram |
| `GET /api/devices/:devaddr/signal-trends` | RSSI/SNR over time |
| `GET /api/devices/:devaddr/distributions` | SF, frequency, gateway breakdown |
| `GET /api/devices/:devaddr/packet-loss` | Missed packets / loss rate |
| `GET /api/devices/:devaddr/duty-cycle` | Busiest hour and average per EU868 sub-band |
| `GET /api/cs-devices` | Devices ChirpStack knows |
| `GET /api/cs-devices/:deveui/…` | The same as `/api/devices/:devaddr/…`, from ChirpStack's events, with `activity` and `packets` |
| `GET /api/cs-devices/by-eui/:deveui` | Name, application and last DevAddr of a ChirpStack device |
| `GET /api/cs-gateway-ids` | Gateways that heard ChirpStack devices |

### Joins

| Endpoint | Description |
|----------|-------------|
| `GET /api/joins` | Recent join requests |
| `GET /api/joins/by-eui` | Grouped by JoinEUI |
| `GET /api/joins/eui/:joinEui/timeline` | Timeline for a specific JoinEUI |

### Statistics

| Endpoint | Description |
|----------|-------------|
| `GET /api/stats/summary` | Overview stats (packets, devices, airtime, duty cycle) |
| `GET /api/stats/operators` | Per-operator breakdown |
| `GET /api/stats/timeseries` | Time series (accepts `interval`, `metric`, `group_by`) |
| `GET /api/stats/duty-cycle` | Duty cycle stats |
| `GET /api/stats/duty-cycle/devices` | Devices over the limit of an EU868 sub-band (`null` outside these sub-bands) |
| `GET /api/stats/downlinks` | Downlink / TX ack stats |
| `GET /api/packets/recent` | Recent packets (accepts `types`, `rssi_min`, `rssi_max`, `search`, `dev_addr`, `gateway_ids`) |
| `GET /api/spectrum/:gw/channels` | Channel usage distribution |
| `GET /api/spectrum/:gw/spreading-factors` | SF distribution |

### Operators & Config

| Endpoint | Description |
|----------|-------------|
| `GET /api/operators` | List custom operators |
| `POST /api/operators` | Add operator (`{prefix, name, priority?}`) |
| `DELETE /api/operators/:id` | Remove operator |
| `GET /api/hide-rules` | List hide rules |
| `POST /api/hide-rules` | Add rule (`{type, prefix, description?}`) |
| `DELETE /api/hide-rules/:id` | Remove rule |
| `GET /api/config/my-devices` | Configured "my devices" prefixes |
| `GET /api/config/operator-colors` | Operator color map |
| `GET /api/config/cs-mode-available` | Whether ChirpStack devices were seen |

### WebSocket

| Endpoint | Description |
|----------|-------------|
| `WS /api/live` | Live packet stream (all gateways) |
| `WS /api/live/:gatewayId` | Live stream for a specific gateway |

Query parameters: `types` (comma-separated: `data`, `join_request`, `downlink`, `tx_ack`), `rssi_min`, `rssi_max`, `search`, `gateway_id`, `gateway_ids`, `group_name`, `filter_mode`, `prefixes`.

## Development

```bash
# Rebuild after backend/source changes (the build checks the types too)
docker compose build analyzer && docker compose up -d

# Restart after config.toml changes (.env changes: docker compose up -d)
docker compose restart analyzer
```

Frontend files (`public/`) are volume-mounted -- changes apply on browser refresh. They are plain scripts, without a build step, except for the Tailwind classes: `npm run build:css` after using a new one.

| Command | |
|---|---|
| `npm run check` | Types |
| `npm run build` | Bundle the server into `dist/` |
| `npm run build:css` | Rebuild `public/tailwind.css` |
| `npm run dev` | Server restarted at each change |

## License

[MIT](LICENSE)
