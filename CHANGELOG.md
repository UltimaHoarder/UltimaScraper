# Changelog

All notable changes to UltimaScraper are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [10.1.0] - 2027-01-02

Videos play from the site without downloading them first, protected ones
included. Jobs can repeat, damaged videos are found and replaced, and media can
be uploaded to Mega or Gofile.

Upgrading from 10.0.0 adds tables, columns and indexes to the database the first
time the backend starts. On a large database that can take several minutes. Back
up first. If you use the bundled PostgreSQL with your own Compose files, read
[Bundled PostgreSQL 16 and 18](docs/operations/upgrades.md#bundled-postgresql-16-and-18)
before you replace `docker-compose.yml`.

### Added

- **Languages:** the WebUI can be shown in Chinese (Simplified), Japanese, Hindi,
  Spanish, German or French. It follows your browser, and **Settings →
  Appearance** changes it. Settings, the Dashboard, Jobs and the navigation are
  translated so far; other pages are still in English. The translations are
  machine drafts that fluent speakers haven't reviewed yet.
- **Translation:** bios, captions and chat messages in another language are shown in
  yours, with the original a click away. It happens in your browser: Chrome uses
  its own translator, and other browsers a model the WebUI server downloads from
  Mozilla once. The text isn't sent to a translation service. You can turn it off
  in **Settings → Appearance**.
- **Dashboard:** a live diagram shows your clusters, hosts, workers, proxies and
  drives, and how work moves through them.
- **Chats:** one list shows the chats of all your accounts, loads more as you
  scroll, and has filters and an unread-only switch.
- **Profiles:** a **Statistics** tab charts a creator's posts and totals over time,
  and a button searches the web for them.
- **Accounts:** **Scrape Paid Subscription Messages** gets the messages of every
  paid subscription, active or expired.
- **Orders:** an item can be moved to another order or a new one, and an incomplete
  order shows what it still needs.
- **Subscriptions:** search by description, and filter by active or expired. Users,
  Subscriptions and Favourites can be filtered by downloaded.
- **Network:** the address in many proxies can be replaced at once, with a preview.
- **System:** the site folder names used to find existing downloads can be edited.
- **Settings:** a **DRM Devices** tab shows which Widevine device files the backend
  uses and lets you change them. Before, they could only be set during setup.
- **Upgrades:** **Upgrade** in the WebUI backs up the database first when it is part
  of the install. You can untick it, and your choice is remembered. Uninstalling
  keeps these backups unless you delete the data too.
- **Uploads:** **Tools → Upload** copies a performer's downloaded media to your
  Mega or Gofile accounts, split into parts that fit them. It can re-encode
  videos on the way, adds the posts' metadata, and gives each part a share
  link. The files on your disk are never changed.
- **Repeating jobs:** jobs scheduled to run every few minutes, hours or days,
  or on a cron expression (in UTC), now repeat. Each run is its own job and
  the next is scheduled when it finishes. A job repeats at most every 5
  minutes, and cancelling a run ends the series.
- **Damaged videos:** a downloaded video is checked for damage when it is
  downloaded and when you play it. A damaged file is replaced with a fresh copy
  while the site still has the video, and the old file is kept unless the new
  one is sound. Upgrading adds a `file_checks` table to each site's database.
- **Content library:** **Filters** has a video length range, in minutes. It is
  kept in saved loadouts.
- **Content cards:** "View Content" in the card menu opens the post on OnlyFans
  or Fansly.
- **Protected videos:** the player has a quality menu. Videos start in the
  original quality, and your choice is remembered.
- **Protected videos:** ones you haven't downloaded get a thumbnail, from the
  site or from the video when you first play it. Upgrading adds a
  `thumbnail_url` column to each site's `media_urls` table.
- **Chats:** protected videos you haven't downloaded play in Chats and show
  their thumbnail there, unless the message is still locked.
- **Content cards:** "View all media" opens every image, video and audio file of
  a post or message in one window.
- **Video covers:** turn on **Save video covers** in a backend's **Node
  Configuration**, under **Storage & Formats**, and scrapes save each video's
  cover image, named by media ID, in a `Covers` folder next to `Videos`. It
  works with **Download Media** off, so scraping again fills in covers for
  videos you already have. It is off by default, and Fansly isn't supported yet.

### Changed

- **Downloads:** changed download limits apply to downloads that are already running.
- **Accounts:** when a proxy is rate limited, a task moves to another of its account's
  proxies instead of waiting. Tasks that start together spread over the proxies, and
  proxy changes reach running workers without a restart.
- **Merge Performers:** folders under a site's other folder names count too, and
  performers merge in the order you tick them, so space one frees counts for the next.
- **Tools:** each tool opens in its own window from a searchable list.
- **Jobs:** a job's tasks can be searched and filtered by type, and a waiting download
  names the scrape it waits for.
- **Docker:** new installs run PostgreSQL 18. Installs with a PostgreSQL 16 archive
  stay on 16: upgrades from the WebUI see to it, and with your own Compose files
  you add three lines to `.env` first. See the upgrade guide, which also explains
  how to move to 18.
- **Jobs:** when several of your accounts follow a creator and a job names none,
  it picks one in a fixed order: the creator's preferred account, then the
  subscription that runs longest, then the lowest account ID.
- **Playback:** videos stream from the site first and play your downloaded file
  only when the site can't serve them. If the file doesn't play either, the post
  or message is fetched from the site again and the video retried with its new
  link. DRM video still plays from the file first.
- **Media links:** each account's link to every file is kept in the site's
  `media_urls` table, not only its links to protected videos. The player and
  downloads use the account's own unexpired link first and fall back to
  `media.url`, which holds the last link any account saved.
- **Playback:** when a video can't be opened, the player says whether the post
  was probably deleted, your accounts have no access, or the site refused the
  account's login. If the site gave no reason, it says that.

### Fixed

- **Docs:** the commands that back up the database on the Docker page, and restore it
  in the upgrade guide, work on a standard install. They used a database user that
  doesn't exist there.
- **Security:** Vite, which serves the WebUI when you run it from source, is updated to
  close a hole that let others on your network run code on your machine. Docker
  installs weren't affected. Axios and other packages are updated too.
- **Downloads:** files that were already on disk are marked as downloaded and get the
  post's date. Copy-protected videos you already have are no longer fetched again.
- **Jobs:** tasks a busy worker holds no longer lose their place while they wait.
- **Logs:** old runtime logs are deleted after the retention time.
- **Media links:** scraping an item again with an account that can't view it no
  longer removes the link another account saved in `media.url`.
- **Profiles:** opening a profile whose last refresh failed more than 5 minutes
  ago tries again after a restart instead of showing the old error.
- **Users:** sorting by date, price, post count or last check no longer times
  out on large databases. Creators who were never checked come last. Upgrading
  adds two small indexes on post counts, which can take several minutes on a
  large database.
- **Users:** the totals no longer time out when a lot of creators match. They are
  then estimated from a sample and shown with a "~".
- **Jobs:** an open job page no longer slows its own download. It streamed every
  video being downloaded a second time, as a preview; videos now get a still
  once they are saved.
- **Media page:** video tiles show a still of the saved file. They opened the full
  video from the site for every tile, which could slow running downloads.
- **Playback:** a video nobody is watching, such as one left paused, no longer
  holds its connection to the site open. After a minute the backend lets go of
  it, and fetches the rest when you play on. Many of them could slow every
  download that uses the same proxy.
- **Protected videos:** playback starts sooner and no longer freezes while the
  sound goes on. The backend keeps its connections to the site open instead of
  making a new one for every part of a video.
- **Thumbnails:** a video you haven't downloaded gets its thumbnail through an
  account that can open it, where it could fail before.
- **Content cards:** a video without a thumbnail keeps its duration and play
  button.
- **Accounts:** testing an OnlyFans account now asks OnlyFans whether it is
  still signed in. Before, a signed-out account could still show "valid".
- **Downloads:** after a rate limit, jobs no longer stay "Running" or
  "Queued" forever when the site answers the rate-limit check with "not
  signed in". Requests resume and fail or finish normally.
- **Content cards:** "Copy Link" and "View Profile" use the addresses OnlyFans and
  Fansly use, such as `onlyfans.com/<post>/u<creator>`.
- **Playback:** copy-protected videos that aren't downloaded now go through the
  protected player everywhere, not only on the Media page. Their segments were
  requested from a wrong address, their licences without signing in, and both
  through any account instead of the one the link was issued to.
- **Playback:** copy-protected videos play in the best quality from the start,
  instead of changing with your connection and the size of the player.
- **Playback:** the play button no longer shows while a video changes source, and
  the player always covers the whole page instead of the card it was opened from.
- **Playback:** when a video is locked in one post or message and free or bought
  in another, the open one is fetched first.
- **Playback:** fetching a message again no longer fails with an error when the
  site no longer lists that message.
- **Playback:** streaming from the site supports seeking, and long or large
  videos no longer stop after two minutes or fail above 500 MB.
- **Logs:** failed downloads no longer write the media's signed link to the
  backend's log.

## [10.0.0] - 2026-12-08

A complete rebuild of UltimaScraper as a self-hosted platform you run from your
browser. It follows v7.4.1; 8.x and 9.x are skipped because those numbers were
already used by earlier builds and the old `ultima-scraper` package on PyPI.

### Added

- **WebUI:** a dashboard to queue jobs, browse your library, manage accounts and
  creators, and watch workers, throughput and storage live.
- **Setup wizard:** installs the backend, workers, PostgreSQL and Redis on this
  machine or another one over SSH, and checks each step.
- **Jobs and workers:** parallel downloads across many creators, one-click
  retries, and tasks that go back in the queue when a worker stops.
- **Library:** search captions and messages, filter by creator, type or date,
  and preview photos, videos and audio.
- **Statistics:** account creation, posting activity and recurring patterns,
  per site.
- **Clusters:** several backends and workers on one database, run as one
  cluster, with invites for other WebUIs.
- **Storage:** archives spread over several drives, with free-space warnings.
- **Accounts and proxies:** each account can use several proxies and spreads
  its tasks across them; a proxy benched after a rate limit is skipped until
  it recovers.
- **Errors tab:** a job lists every failed file with its link, HTTP status and
  the reason it failed, however many files the task processed.
- **Merge Performers:** folds a renamed creator's folders into one and removes
  the old username's links.
- **Webhooks and plugins** to react to events and extend UltimaScraper.
- **Docker images** for amd64 and arm64: one full image that runs the backend,
  workers and WebUI, each in its own container, and separate backend, worker
  and WebUI images for those who want one role each. Started on its own with
  no database or Redis settings, the full image runs the WebUI. That WebUI can
  then run the backend and workers in the same container once it joins a
  cluster, for single-container NAS apps such as TrueNAS.

### Changed

- **License:** UltimaScraper is now licensed under the GNU Affero General
  Public License v3.0 or later (AGPL-3.0-or-later), in place of the GPL-3.0 of
  earlier versions.

### Security

- The WebUI is protected by a password of at least 8 characters, with
  HttpOnly, SameSite=Strict session cookies and same-origin checks on writes.
- The WebUI answers only to local and configured host names, which stops DNS
  rebinding, and asks for a setup code when first opened from elsewhere or
  through a reverse proxy.
- Saved logins and other secrets are encrypted at rest.

[Unreleased]: https://github.com/UltimaHoarder/UltimaScraper/compare/v10.1.0...HEAD
[10.1.0]: https://github.com/UltimaHoarder/UltimaScraper/compare/v10.0.0...v10.1.0
[10.0.0]: https://github.com/UltimaHoarder/UltimaScraper/releases/tag/v10.0.0
