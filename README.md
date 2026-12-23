# <img src="src/UltimaScraperWeb/webui/public/favicon.svg" alt="" width="40" height="40" align="top"> UltimaScraper

<a href="https://buymeacoffee.com/datahoarders" target="_blank" rel="noopener noreferrer"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black" alt="Buy Me a Coffee"></a>
<a href="https://www.webshare.io/?referral_code=s8w96gu8w77g" target="_blank" rel="sponsored noopener noreferrer"><img src="https://img.shields.io/badge/Proxies-Webshare-1a73e8?style=for-the-badge" alt="Proxies by Webshare"></a>

**Your creator archive, on autopilot.** UltimaScraper saves the posts, messages,
stories and media from the creators you follow on OnlyFans, Fansly and LoyalFans,
and gives you a beautiful dashboard to run it all from your browser.

![The UltimaScraper dashboard](docs/assets/screenshots/dashboard.png)

<table>
  <tr>
    <td><a href="docs/assets/screenshots/jobs.png"><img src="docs/assets/screenshots/jobs.png" alt="Jobs"></a><br><sub>⚡ Jobs: the queue and its history</sub></td>
    <td><a href="docs/assets/screenshots/job-errors.png"><img src="docs/assets/screenshots/job-errors.png" alt="Job errors"></a><br><sub>🩺 Errors: every failed file and why it failed</sub></td>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/users.png"><img src="docs/assets/screenshots/users.png" alt="Users"></a><br><sub>👥 Users: creators and their archives</sub></td>
    <td><a href="docs/assets/screenshots/statistics.png"><img src="docs/assets/screenshots/statistics.png" alt="Statistics"></a><br><sub>📊 Statistics: how your archive grows</sub></td>
  </tr>
  <tr>
    <td><a href="docs/assets/screenshots/auths.png"><img src="docs/assets/screenshots/auths.png" alt="Auths"></a><br><sub>🔑 Auths: accounts spread over several proxies</sub></td>
    <td><a href="docs/assets/screenshots/setup-review.png"><img src="docs/assets/screenshots/setup-review.png" alt="Setup wizard"></a><br><sub>🧙 Setup wizard: up and running in a few clicks</sub></td>
  </tr>
</table>

<sub>Screenshots use made-up demo data.</sub>

## ✨ Features

- 🖥️ **Everything in your browser.** Queue jobs, browse your library and manage
  accounts from one dashboard. No command line needed.
- 📥 **Grab it all.** Timeline and archived posts, stories and highlights,
  messages with their attachments, and recorded streams.
- ⚡ **Fast and parallel.** Workers download many creators at once, and new
  work slots in the moment a download finishes.
- 🔁 **Pick up where you left off.** Every failed file is listed with its cause,
  failed items retry with one click, and a crashed worker's tasks go straight
  back in the queue.
- 🌐 **Proxies built in.** Give each account several proxies or a proxy group,
  and its work spreads across them.
- 🖼️ **A library you'll actually use.** Search captions and messages, filter by
  creator, type or date, and preview photos, videos and audio right in the page.
- 📊 **See your archive grow.** Charts of new accounts, posting activity and
  busiest hours, days and months, per site.
- 📡 **Live dashboard.** Watch jobs, workers, throughput and disk space update
  in real time.
- 🧙 **Guided setup.** A wizard installs everything on this machine, or on
  another one over SSH, and checks it as it goes.
- 🌐 **Grow to many machines.** Add more servers and workers whenever you like,
  run them as one cluster, and invite other dashboards to share it.
- 💾 **Storage aware.** Spread your archive over several drives, with warnings
  before one fills up.
- ☁️ **Copies in the cloud.** Upload a creator's archive to your own Mega or
  Gofile accounts. It splits to fit them, and videos can be shrunk on the way.
- 🔔 **Webhooks and plugins.** Get notified when things happen, and extend
  UltimaScraper with plugins.
- 🔐 **Private by design.** It runs on your own hardware, protects the
  dashboard with a password, and keeps saved logins encrypted.

## 🚀 Quick start

You need [Docker](https://docs.docker.com/get-docker/) with Compose.

```bash
git clone https://github.com/UltimaHoarder/UltimaScraper.git
cd UltimaScraper
cp .env.example .env
```

Open `.env` and set `POSTGRES_PASSWORD` and `REDIS_PASSWORD` to long random
values (`openssl rand -hex 24` makes a good one). Then start it:

```bash
docker compose up -d
```

🎉 Open **http://localhost:21120**, choose a password, and the setup wizard
takes it from there. If you open it from another device, enter the setup code
that `docker compose logs webui` prints.

> [!IMPORTANT]
> UltimaScraper creates an encryption key on first start. Back it up: your saved
> logins can't be read without it. The [Docker guide](https://ultimahoarder.github.io/UltimaScraper/operations/docker/)
> shows where it lives.

## 📚 Learn more

The full documentation is at [ultimahoarder.github.io/UltimaScraper](https://ultimahoarder.github.io/UltimaScraper/).

- 🏁 [Quick start guide](https://ultimahoarder.github.io/UltimaScraper/getting-started/quickstart/)
- 🧭 [Using the WebUI](https://ultimahoarder.github.io/UltimaScraper/user-guide/webui-overview/)
- ⚡ [Running jobs](https://ultimahoarder.github.io/UltimaScraper/user-guide/job-management/)
- 🔑 [Accounts, proxies and creators](https://ultimahoarder.github.io/UltimaScraper/user-guide/accounts-profiles/)
- ☁️ [Uploading to Mega and Gofile](https://ultimahoarder.github.io/UltimaScraper/user-guide/uploads/)
- 🐳 [Docker guide](https://ultimahoarder.github.io/UltimaScraper/operations/docker/)
- ⬆️ [Upgrading](https://ultimahoarder.github.io/UltimaScraper/operations/upgrades/)
- 🛠️ [Developing UltimaScraper](https://ultimahoarder.github.io/UltimaScraper/getting-started/native-development/)

## ⚖️ Use responsibly

Only archive content you have legitimate access to, and respect creators and
each site's terms. You are responsible for how you use UltimaScraper.

## ☕ Support

If you find UltimaScraper helpful, consider supporting the project:

<a href="https://buymeacoffee.com/datahoarders" target="_blank" rel="noopener noreferrer"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="50"></a>

🌐 **Need proxies?** UltimaScraper can spread its work over proxies from the
**Network** page. Sign up for [Webshare](https://www.webshare.io/?referral_code=s8w96gu8w77g) through our affiliate link and
**you'll get 10 free proxies** to see how much they help. It supports the project
at no extra cost to you.

> **What I use:** I've personally scraped **500 million public OnlyFans profiles in two to three months**
> with UltimaScraper's [Mass Profile Scraper](https://ultimahoarder.github.io/UltimaScraper/user-guide/mps/) (**Tools → Mass Profile Scraper**) and this
> Webshare setup, for around **$30**:
>
> - Proxy server: **Shared**
> - **250 proxies**
> - **5,000 GB** bandwidth
> - **High concurrency**

<a href="https://www.webshare.io/?referral_code=s8w96gu8w77g" target="_blank" rel="sponsored noopener noreferrer"><img src="https://img.shields.io/badge/Proxies-Webshare-1a73e8?style=for-the-badge" alt="Proxies by Webshare"></a>

## 📄 License

UltimaScraper is free software, released under the
[GNU Affero General Public License v3.0 or later](LICENSE). If you run a
modified version as a service for others, you must offer them its source code.
Found a security issue? See [SECURITY.md](SECURITY.md).
