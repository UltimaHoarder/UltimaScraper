# Profiles & Authentications

UltimaScraper signs in to each site with your own accounts, which it calls **auths**. This guide covers adding an
account, spreading its work over proxies, and browsing the creators you follow.

---

## The Auths Page

Open **Auths** in the sidebar. It lists every saved account with its site, status, proxies, worker shard, spending
rule and when it was added and last tested.

![The Auths page: three accounts, each with its proxies, shard and spending rule](../assets/screenshots/auths.png)

- **Refresh** signs the account in again and updates its details. **Manage** edits it, and **Delete** removes it.
- Tick several accounts to **Test**, **Enable** or **Disable** them together.
- **Update Subscriptions** refreshes the list of creators each account follows.

## Adding an Account

Click **Add Account**, choose the site, and paste one of these:

- **cURL**: in your browser's DevTools, open the Network tab while signed in to the site, right-click a request to
  the site's API and choose **Copy as cURL**.
- **Auth JSON**: the account's values as JSON, such as `sess`, `auth_id`, `user_agent` and `x_bc`.

UltimaScraper reads the credentials out of what you paste, shows them, and checks the account before saving it. It
keeps these parts of the request for each site:

| Site | Credentials kept |
|---|---|
| **OnlyFans** | App token, cookie, X-BC and user agent |
| **Fansly** | Authorization and user agent |
| **Privacy** | Authorization and user agent |
| **DarkFans** | Cookie and user agent |

Other sites keep every part they find.

**Spender Type** decides which subscriptions the account may pay for: any price, free only, or paid only.

Saved credentials are encrypted. Back up the encryption key; see the [Docker guide](../operations/docker.md).

---

## Proxies for an Account

An account can use several proxies. Its tasks are spread across them, so the site sees the account from several IPs
at once. Add the proxies on the **Network** page first, then open **Manage** on the account:

![Manage Auth: an account with three proxies, the first one primary, and the Residential proxy group](../assets/screenshots/auth-proxies.png)

- **Add a proxy** adds one to the account's list. The first one is the **primary**; the arrows reorder the list and
  **×** removes a proxy.
- **Proxy groups** adds every enabled proxy in a group. Group proxies on the **Network** page.
- With no proxies, the account connects directly.

When a site rate-limits one of the proxies, the account's tasks skip that proxy for a while and use the others.

The setup wizard asks for the same things: you add proxies in its storage and network step, and pick them for each
account in its accounts step.

!!! tip "Need proxies?"
    Scrapes can run through proxies, which you add on the **Network** page.
    Sign up for [Webshare](https://www.webshare.io/?referral_code=s8w96gu8w77g){ rel="sponsored noopener" target="_blank" } through our
    affiliate link and you'll get **10 free proxies** to see how much they help. It also
    supports UltimaScraper.

    I've personally scraped 500 million public OnlyFans profiles in two to three months with the
    [Mass Profile Scraper](mps.md) (**Tools → Mass Profile Scraper**) and a Webshare **Shared** proxy
    server: 250 proxies, 5,000 GB bandwidth and high concurrency, for around $30.

---

## Creators: Users and Subscriptions

**Users** lists every creator in your archive; **Subscriptions** lists the ones your accounts follow.

![The Users page: creator cards with their site, status, counts and actions](../assets/screenshots/users.png)

- Search by name or by description, and filter by site, status and more with **Filters**.
- Each card shows the creator's site, whether they're active, downloaded or subscribed, and their post, photo and
  video counts and price.
- **Download** queues a job for that creator. **+ Watch** adds them to the watch list, so new content is fetched as
  it appears.
- Click cards to select several, then **Scrape**, **Watch** or **Ignore** them together. `Ctrl`/`Cmd`+`A` selects
  every visible card.
- The star marks a creator as a favourite; the **Favourites** page lists them.
