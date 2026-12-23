# Putting it online

Needs Docker with Compose, a domain name pointing at the machine, and ports 80 and 443 open.

1. Create a fine-grained GitHub token with access to public repositories and no other permissions. That is enough to download other people's builds.
2. Save it as `deploy/secrets/github_token`, readable by the container's user (id 1000):
   `sudo chown 1000 deploy/secrets/github_token && sudo chmod 400 deploy/secrets/github_token`
3. Start it: `cd deploy && SITE_ADDRESS=flash.example.org docker compose up -d --build`
4. Check `https://flash.example.org/healthz`.

| Setting | Default | Meaning |
|---|---|---|
| `CACHE_MB` | 200 | Hard limit for stored designs |
| `MIN_FREE_MB` | 500 | Stop storing when the disk has less free than this |

The example menu on the front page is in `web/src/ui/Examples.tsx`. The "Try" links on `/box` are in `server/examples.json`; the server also keeps its own copy of those designs, so they work when GitHub doesn't. Rebuild after changing either.

`/testing` builds Wokwi projects and Verilog in the visitor's browser. The first image build prepares its tools, which takes about three minutes; `web/toolchain/toolchain.json` says which versions. After changing them or how they are prepared, change `folder` too, because browsers keep the files of a folder forever. To use the page with `./dev run dev`, run `./dev run toolchain` once.

The same steps work on a Raspberry Pi with a 64-bit system. Build it on the Pi itself.

## Beside another site that already uses Caddy

Ports 80 and 443 can only belong to one program, so let the other site's Caddy pass visitors on.
`deploy/beside/` does this for a Compose project named `website` with a service named `caddy`:

1. Build the image on a bigger machine if the server is small, then copy it over:
   `docker build -t tt-fpga-flasher -f deploy/Dockerfile . && docker save tt-fpga-flasher | gzip | ssh SERVER 'gunzip | docker load'`
2. Copy `deploy/beside/` to `/root/tt-fpga-flasher/` on the server, with the token in `secrets/github_token` (owner 1000, mode 400).
3. Put the flasher's address in `/root/tt-fpga-flasher/Caddyfile`.
4. Copy `website.override.yml` next to the website's `docker-compose.yml` as `docker-compose.override.yml`. Compose reads it by itself, so the website's own files stay as they are.
5. Run `docker compose up -d` in the website's folder, then in `/root/tt-fpga-flasher`.

The website's own updates don't update the flasher: repeat step 1, then `docker compose up -d` in `/root/tt-fpga-flasher`.

To undo it, in this order (the website's Caddy needs the flasher's folder for as long as the override file exists): stop the flasher with `docker compose down`, delete the override file, and run `docker compose up -d` in the website's folder.
