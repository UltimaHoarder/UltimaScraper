# Upgrades & Database Migrations

This guide describes how to upgrade UltimaScraper installations safely, run database schema migrations, and perform backups and rollbacks.

---

## Upgrade Workflow (Docker Compose)

### 1. Create Pre-Upgrade Backup
Always back up both the PostgreSQL database and the configuration volume before applying an upgrade. An **Upgrade** from the WebUI backs up the bundled database for you unless you untick it; see [Deployment Lifecycle Operations](installer.md#deployment-lifecycle-operations). Otherwise, run:

```bash
# 1. Export database dump
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > pre_upgrade_$(date +%Y%m%d_%H%M%S).sql

# 2. Archive config volume
docker run --rm -v ultimascraper_usr_config:/config -v $(pwd):/backup alpine \
    tar -czf /backup/pre_upgrade_config_$(date +%Y%m%d_%H%M%S).tar.gz -C /config .
```

### 2. Update Image Tag or Version
Edit `.env` to specify the new release tag:

```env
USR_VERSION=10.1.0
```

### 3. Pull and Apply
Coming from 10.0.0 or earlier with the bundled PostgreSQL and your own Compose files? Do [Bundled PostgreSQL 16 and 18](#bundled-postgresql-16-and-18) first.

Coming from a version where every service had its own image? Take `docker-compose.yml` from the new release too. Services then run the full image, except those your `.env` gives one with `USR_BACKEND_IMAGE`, `USR_WORKER_IMAGE` or `USR_WEBUI_IMAGE`; remove those lines to use the full image for everything. Installs made by the setup wizard get the new Compose files and the full image from **Upgrade**.

Pull the new release image and recreate containers:

```bash
docker compose pull
docker compose up -d
```

### Bundled PostgreSQL 16 and 18

New installs run PostgreSQL 18. Installs from 10.0.0 and earlier have a PostgreSQL 16 archive, which 18 can't open, and they stay on 16. UltimaScraper works with both, so you don't have to move.

- **Installed with the setup wizard:** nothing to do. An upgrade from the WebUI keeps the install on PostgreSQL 16.
- **Your own Compose files:** before you replace `docker-compose.yml` with the new one, add these lines to `.env`:

  ```bash
  POSTGRES_IMAGE=pgvector/pgvector:pg16
  POSTGRES_VOLUME=postgres_data
  POSTGRES_MOUNT=/var/lib/postgresql/data
  ```

Without them, the `postgres` container doesn't start, and its log says it found a PostgreSQL 16 archive. Your data is untouched: add the lines and run `docker compose up -d` again.

#### Moving to PostgreSQL 18

This is optional. It copies the archive into a new volume, `postgres18_data`, with a dump and a restore, and leaves the old `postgres_data` volume as it was. On a large archive it takes hours, and the dump needs free disk space.

1. On the new release, still on PostgreSQL 16, stop everything that writes and take a dump:

   ```bash
   docker compose stop backend worker webui
   docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > ultima_archive.dump
   ```

2. In `.env`, remove the three `POSTGRES_IMAGE`, `POSTGRES_VOLUME` and `POSTGRES_MOUNT` lines and add `POSTGRES_IGNORE_OLD_DATA=1`. Start only PostgreSQL, which creates an empty PostgreSQL 18 database:

   ```bash
   docker compose up -d postgres
   ```

   Don't start the backend yet. It would create a fresh schema that the restore then collides with.

3. Restore the dump:

   ```bash
   docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' < ultima_archive.dump
   ```

4. Remove `POSTGRES_IGNORE_OLD_DATA` from `.env` and start everything:

   ```bash
   docker compose up -d
   ```

To go back, put the three lines in `.env` again and run `docker compose up -d`. Keep the old `postgres_data` volume and the dump until you're sure the new database has everything.

If you don't use the bundled PostgreSQL, your server needs PostgreSQL 16 or newer with pgvector installed (see [PostgreSQL Requirements](docker.md#postgresql-requirements-pgvector)).

---

## Database Migrations

UltimaScraper manages its database schema declaratively using asynchronous migration scripts:

- **Automatic Startup Application**: When the `backend` container starts, it inspects current schema revision markers in PostgreSQL. Any pending migrations are applied transactionally before incoming API traffic is accepted.
- **Fail-Safe Startup**: If a migration fails or the database schema is incompatible, the backend halts and emits diagnostic logs rather than serving requests with partial schemas.

### Verifying Schema Status Manually

To verify that the current database schema matches backend expectations:

```bash
# In Docker:
docker compose exec backend python -m ultima_scraper_backend.bootstrap --check

# In native development:
uv run python -m ultima_scraper_backend.bootstrap --check
```

---

## Rollback Procedure

If an upgrade encounters unexpected behavior or breaking hardware constraints:

1. Stop running containers:
   ```bash
   docker compose down
   ```
2. Revert the version tag in `.env` to the previous version:
   ```env
   USR_VERSION=10.0.0
   ```
3. If database migrations made schema modifications that are incompatible with the previous version, restore the database dump:
   ```bash
   docker compose up -d --wait postgres
   docker compose exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
   docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB"' < pre_upgrade_YYYYMMDD_HHMMSS.sql
   ```
   A backup the WebUI made ends in `.dump`. Restore it with this as the last command instead:
   ```bash
   docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' < backups/10.0.0-YYYYMMDD-HHMMSS.dump
   ```
4. Restore previous config if necessary, then restart the stack:
   ```bash
   docker compose up -d
   ```
