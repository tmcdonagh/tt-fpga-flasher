# The box: one board, everyone's phones

`/box` shows a board that is connected to a Raspberry Pi: live video, its outputs, and a form that loads a design from GitHub. People get in with a QR code. The Pi runs the fpgas.online programs `fpgas-tt` and `fpgas-cam`, unmodified.

There are two ways to connect the Pi:

- **Wired:** the server can reach the Pi's port 8765 directly. The Pi needs nothing extra.
- **Walk-around:** the Pi is on somebody's Wi-Fi and connects to the server itself.

First put the flasher online as in [deploy.md](deploy.md).

## Settings

Add `deploy/box/flasher.override.yml` to the flasher's Compose files, and put these in its `.env`.

| Setting | Example | Meaning |
|---|---|---|
| `BOX_NAME` | `pi5` | Name shown on the page |
| `BOX_PI_URL` | `http://10.21.0.105:8765` | The board program. Leave it out for a walk-around Pi |
| `BOX_VIDEO_URL` | `https://example.org/cam/pi5/whep` | The camera's WHEP address |
| `BOX_PUBLIC` | `1` | Anyone may watch. Loading still needs the code |

Make the owner's code, readable by the container's user (id 1000):

```
head -c 18 /dev/urandom | base64 | tr '+/' '-_' > secrets/box_owner_code
chown 1000 secrets/box_owner_code && chmod 400 secrets/box_owner_code
```

Then `docker compose up -d`. Open `https://YOUR-SERVER/box#OWNER-CODE` once; that browser is now the owner's and shows the QR code for everyone else. "New code" on that page cuts off everyone who used the old one.

## A wired Pi

Set `BOX_PI_URL` to the Pi and `BOX_VIDEO_URL` to the address its video already has. The container has to be able to reach both. If the video server only listens on 127.0.0.1, use its public address.

`flasher.override.yml` joins the network `tt-fpga-box_box`, which the next section creates. For a wired Pi only, remove `networks` from that file.

## A walk-around Pi

### On the server

1. Copy `deploy/box/` there. In its `.env`, set `VIDEO_HOST` to the server's public address. If another mediamtx already uses port 8189, also set `VIDEO_PORT`.
2. Build the connection's image: `docker compose build link`.
3. Put the Pi's key (below) in `secrets/pi_keys`, then `docker compose up -d`.
4. Open TCP port 2222 and the video port, both UDP and TCP, in the firewall or router.
5. Set `BOX_VIDEO_URL=http://video:8889/pib/NAME/whep`, with the Pi's `NAME`.

The Pi's key can offer the board and send video. It gets no shell and no other address.

### On the Pi

Raspberry Pi OS Lite (bookworm, 32-bit) with the apt.fpgas.online package source added.

1. Build the package with `pi/build.sh`, copy `pi/dist/tt-box.deb` over, and `sudo apt install ./tt-box.deb`. It prints the Pi's key.
2. Set `SERVER` and `NAME` in `/etc/tt-box.conf`.
3. Save the server's host key, so the Pi can't be fooled by another server. On the server:
   `docker compose exec link cat /keys/host.pub`. On the Pi, in `/etc/tt-box/server_key`: `server ` followed by that line.
4. `sudo systemctl restart tt-box-link fpgas-cam`

`CAMERA` picks the ribbon or the USB camera. `UPSIDE_DOWN=yes` turns the picture.

Another Wi-Fi network: `sudo nmcli device wifi connect NAME password PASSWORD`, or if it is out of range, `sudo nmcli connection add type wifi con-name NAME ssid NAME wifi-sec.key-mgmt wpa-psk wifi-sec.psk PASSWORD`.

## Moving a Pi to another server

Set up the new server, add the Pi's key there, then change `SERVER`, `PORT` and `/etc/tt-box/server_key` on the Pi and restart `tt-box-link`. The old server can then be switched off.

## Removing it

`docker compose down -v` in the box folder, remove the `BOX_*` settings and the override file, and `docker compose up -d` for the flasher. On the Pi: `sudo apt purge tt-box`.
