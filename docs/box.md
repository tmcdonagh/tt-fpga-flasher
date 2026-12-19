# The box: one board, everyone's phones

`/box` shows a board that is connected to a Raspberry Pi: live video, its outputs, and a form that loads a design from GitHub. People get in with a QR code. The Pi runs the fpgas.online programs `fpgas-tt` and `fpgas-cam`, unmodified.

There are two ways to connect the Pi:

- **Wired:** the server can reach the Pi's port 8765 directly. The Pi needs nothing extra.
- **Walk-around:** the Pi is on somebody's Wi-Fi and connects to the server itself.

First put the flasher online as in [deploy.md](deploy.md).

## Settings

Put these in the flasher's `.env`, next to its `compose.yaml`, together with `SITE_ADDRESS` if you use it. The first line adds the box to the flasher.

| Setting | Example | Meaning |
|---|---|---|
| `COMPOSE_FILE` | `compose.yaml:box/flasher.override.yml` | Where `flasher.override.yml` is, after the flasher's own file |
| `BOX_NAME` | `pi5` | Name shown on the page |
| `BOX_PI_URL` | `http://10.21.0.105:8765` | The board program. Leave it out for a walk-around Pi |
| `BOX_VIDEO_URL` | `https://example.org/cam/pi5/whep` | The camera's WHEP address |
| `BOX_PUBLIC` | `1` | Anyone may watch. Loading still needs the code |

Make the owner's code, readable by the container's user (id 1000):

```
head -c 18 /dev/urandom | base64 | tr '+/' '-_' > secrets/box_owner_code
chown 1000 secrets/box_owner_code && chmod 400 secrets/box_owner_code
```

Next, follow the section for your Pi. After that, open `https://YOUR-SERVER/box#OWNER-CODE` once; that browser is now the owner's and shows the QR code for everyone else. "New code" on that page cuts off everyone who used the old one.

## A wired Pi

Set `BOX_PI_URL` to the Pi and `BOX_VIDEO_URL` to the address its video already has. The container has to be able to reach both. If the video server only listens on 127.0.0.1, use its public address.

`flasher.override.yml` joins the network `tt-fpga-box_box`, which only a walk-around Pi needs. Remove both `networks` parts from that file.

Then `docker compose up -d`.

## A walk-around Pi

### On the Pi, first half

Raspberry Pi OS Lite (bookworm, 32-bit) with the apt.fpgas.online package source added.

1. Build the package with `pi/build.sh`, copy `pi/dist/tt-box.deb` over, and `sudo apt install ./tt-box.deb`. It prints the Pi's key.
2. Set `SERVER` and `NAME` in `/etc/tt-box.conf`.

### On the server

1. In `deploy/box/`, make a `.env` with `VIDEO_HOST`, the server's public address. If another mediamtx already uses port 8189, also set `VIDEO_PORT`.
2. Put the Pi's key in `deploy/box/secrets/pi_keys` and `chmod 644` it.
3. `docker compose build link && docker compose up -d`
4. Open TCP port 2222 and the video port, both UDP and TCP, in the firewall or router.
5. In the flasher's `.env`, set `BOX_VIDEO_URL=http://video:8889/pib/NAME/whep` with the Pi's `NAME`, then `docker compose up -d` there.
6. Show the server's host key: `docker compose exec link cat /keys/host.pub` in `deploy/box/`.

The Pi's key can offer the board and send video. It gets no shell and no other address.

### On the Pi, second half

1. Put `server ` followed by the server's host key in `/etc/tt-box/server_key`, so the Pi can't be fooled by another server.
2. `sudo systemctl restart tt-box-link fpgas-cam`
3. When it works, protect the card against power cuts: `sudo raspi-config nonint enable_bootro `sudo raspi-config nonint enable_overlayfs && sudo reboot`. From then`sudo raspi-config nonint enable_overlayfs && sudo reboot`. From then sudo raspi-config nonint enable_overlayfs `sudo raspi-config nonint enable_overlayfs && sudo reboot`. From then`sudo raspi-config nonint enable_overlayfs && sudo reboot`. From then sudo reboot`. From then on every change is gone after a restart.

To change something later, such as adding a Wi-Fi network: `sudo raspi-config nonint disable_overlayfs && sudo reboot`, make the change, then do step 3 again.

`CAMERA` picks the ribbon or the USB camera. `UPSIDE_DOWN=yes` turns the picture.

Another Wi-Fi network: `sudo nmcli device wifi connect NAME password PASSWORD`, or if it is out of range, `sudo nmcli connection add type wifi con-name NAME ssid NAME wifi-sec.key-mgmt wpa-psk wifi-sec.psk PASSWORD`.

## Moving a Pi to another server

Set up the new server, add the Pi's key there, then change `SERVER`, `PORT` and `/etc/tt-box/server_key` on the Pi and restart `tt-box-link`. The old server can then be switched off.

## Removing it

Remove `COMPOSE_FILE` and the `BOX_*` settings from the flasher's `.env` and `docker compose up -d` there. Then `docker compose down -v` in `deploy/box/`. Left over: the volume `tt-fpga-flasher_box` and `secrets/box_owner_code`. On the Pi: `sudo apt purge tt-box`.
