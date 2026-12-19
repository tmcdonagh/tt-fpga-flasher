# Putting it online

Needs Docker with Compose, a domain name pointing at the machine, and ports 80 and 443 open.

1. Create a GitHub token that can read public repos and nothing else.
2. Save it as `deploy/secrets/github_token`, readable by the container's user (id 1000):
   `sudo chown 1000 deploy/secrets/github_token && sudo chmod 400 deploy/secrets/github_token`
3. Start it: `cd deploy && SITE_ADDRESS=flash.example.org docker compose up -d --build`
4. Check `https://flash.example.org/healthz`.

| Setting | Default | Meaning |
|---|---|---|
| `CACHE_MB` | 200 | Hard limit for stored designs |
| `MIN_FREE_MB` | 500 | Stop storing when the disk has less free than this |

Edit `server/examples.json` to change the "Try" links, then rebuild.

The same steps work on a Raspberry Pi with a 64-bit system. Build it on the Pi itself.
