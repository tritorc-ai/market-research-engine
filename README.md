# TRITORC Market Research Engine
Dependency-free Node app (`server.js`) serving `public/index.html`. Data and secrets live in `DATA_DIR` (default `./data`), never in this repo.
Local: `node server.js` -> http://localhost:5177. Server install: see `deploy/install.sh` (expects the app in /tmp/mre).

## Marketing Terminal access (read only)
`GET /api/terminal/health` needs no key. `GET /api/terminal/market-research` needs `MRE_TERMINAL_KEY` (32+ characters) as `Authorization: Bearer <key>`.
It returns counts, import dates and connection status, never company, contact or key values.

To switch it on, on the server (service is `tritorc-mre` or `mre`):

    sudo install -m 600 /dev/null /etc/tritorc-mre-terminal.env
    sudo sh -c 'echo MRE_TERMINAL_KEY=$(openssl rand -hex 32) > /etc/tritorc-mre-terminal.env'
    sudo mkdir -p /etc/systemd/system/tritorc-mre.service.d
    printf '[Service]\nEnvironmentFile=/etc/tritorc-mre-terminal.env\n' | sudo tee /etc/systemd/system/tritorc-mre.service.d/terminal.conf
    sudo systemctl daemon-reload && sudo systemctl restart tritorc-mre
    sudo cat /etc/tritorc-mre-terminal.env   # put this value in the terminal's RESEARCH_KEY
