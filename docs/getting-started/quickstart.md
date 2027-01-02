# Quickstart with Docker

Deploy a complete UltimaScraper fleet in under five minutes.

UltimaScraper offers two straightforward Docker deployment paths:
- **Path A: All-in-One Compose (Standard)** — Boots WebUI, API, workers, PostgreSQL, and Redis via Docker Compose.
- **Path B: WebUI-Driven Installer (Zero-Config)** — Launches a lightweight WebUI container that automatically provisions and manages backends on this machine or remote hosts over SSH.

---

## Path A: All-in-One Docker Compose

### 1. Clone Configuration & Generate Secrets
Clone the repository and prepare your deployment `.env` file:

```bash
git clone https://github.com/UltimaHoarder/UltimaScraper.git
cd UltimaScraper
cp .env.example .env
```

You can automatically populate all cryptographic keys, admin bearer tokens, and store passwords using the bootstrap tool:

```bash
uv run python -m ultima_scraper_backend.bootstrap --compose --env-file .env
```

*Or manually edit `.env` and set strong random passwords for `POSTGRES_PASSWORD` and `REDIS_PASSWORD`.*

### 2. Pull and Start Services
Start all containers in detached mode:

```bash
docker compose pull
docker compose up -d
```

### 3. Open WebUI & Create Administrator Password
1. Navigate to **`http://localhost:21120`** in your browser.
2. The initial browser connection on your local network will prompt you to create the WebUI administrator password.
   > [!NOTE]
   > If accessing remotely through a reverse proxy or VPN, retrieve the single-use setup code from the container logs:
   > ```bash
   > docker compose logs webui | grep -i "setup code"
   > ```
3. Once your password is set, the **Unified Setup Wizard** opens automatically to finalize your backend configuration.

![The setup wizard's first step: create a new cluster or join an existing one](../assets/screenshots/setup.png)

---

## Path B: WebUI-Driven Installer (Browser Guided)

If you prefer to let the WebUI handle Docker provisioning, container lifecycle, and updates without touching Compose files manually:

### 1. Launch the Standalone WebUI Gateway

```bash
docker run -d \
  --name usr-webui \
  -p 21120:21120 \
  -v usr_webui:/data \
  --add-host host.docker.internal:host-gateway \
  ghcr.io/ultimahoarder/ultimascraper/webui:10.0.0
```

### 2. Complete the Unified Setup Wizard at `/setup`

Open **`http://localhost:21120`**, create your password, and the **Setup Wizard** walks you through these steps:

![Review & Install: the wizard shows what the install adds before it starts](../assets/screenshots/setup-review.png)

1. **Cluster**: create a new cluster, or join an existing one with an invite from another WebUI.
2. **Host**: install on this machine (**Local**) or on another one over SSH (**Remote**). The wizard checks the host's Docker Engine version, CPU architecture (`amd64` / `arm64`), whether it needs sudo, and whether PostgreSQL (`5432`) or Redis (`6379`) already listen there.
3. **Components**: select what runs on the host:
   - **Backend & Worker**: install them here, or run workers on separate hosts.
   - **PostgreSQL & Redis**: Choose **Install here** (a bundled container) or **Use existing** (an external database). An existing PostgreSQL must be version 16 or newer and have [pgvector](../operations/docker.md#postgresql-requirements-pgvector) installed; the bundled one already does.
4. **Connections**: for an existing PostgreSQL or Redis, the **Check** button tests that the host can reach it before anything is installed.
5. **Review & Install**: shows a diagram of what the install adds, asks for a sudo password only if the host needs one, and streams the installation log.
6. **Configure Backend**:
   - **Storage & Network**: choose the download and staging directories, and add your proxies.
   - **DRM**: register a Widevine Content Decryption Module (CDM) for protected media.
   - **Accounts**: add your site accounts, and pick one or more proxies for each.
   - **Review**: check the settings and save them.
7. **Done**: The wizard opens your ready-to-use backend at `/b/{connection_id}/`.

---

## Managing Your Deployments

After setup, manage all deployments directly in the WebUI:
- Open **Manage Backends** in the header.
- View real-time service health, repair stopped containers, trigger one-click image upgrades, or provision additional worker nodes across your network over SSH.

For in-depth details on component combinations and SSH provisioning, see the **[Setup Wizard & Installer Guide](../operations/installer.md)**.
