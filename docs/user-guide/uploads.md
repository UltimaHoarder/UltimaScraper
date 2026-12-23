# Uploads

**Tools → Upload** copies a performer's downloaded media to your own [Mega](https://mega.nz) or
[Gofile](https://gofile.io) accounts. It splits large archives into parts that fit your accounts, can shrink videos on the way, and
never changes the files on your disk.

!!! warning "Before you upload"

    Only upload content you have the right to store there. A share link opens for anyone who has it, so keep links to other
    people's content private. The host's own terms apply too, including its rules on having several accounts.

---

## Hosts

| Host | Account | Space | Needs |
|---|---|---|---|
| **Mega** | Email and password | 20 GB per free account | `megatools` or MEGAcmd on the backends that upload |
| **Gofile** | API token, from your Gofile profile page | Whatever the account reports | Nothing extra |

The Docker images include `megatools`. If the host picker says **Tools missing on this backend**, install one of the two there.

---

## Start an upload

Open **Tools → Upload**, press **New upload** and go through the steps:

1. **Host**: choose Mega or Gofile.
2. **Accounts**: tick the accounts to use. Add your own under **Add your own account**; the login is checked straight away and stored
   encrypted. **Use at most (GB)** keeps an upload from filling the whole account.
3. **Performer**: pick the site and search for the performer. Only downloaded media is listed. Choose what goes up by content type, paid
   or free, and media type.
4. **Layout & encoding**: set the folders, the metadata, the backends that upload, and whether to re-encode videos. See below.
5. **Plan**: check the parts, their sizes and the account each one goes to. Nothing is uploaded until you press **Start upload**.

The plan warns you about files that don't fit in the chosen accounts, and about files marked as downloaded that are no longer on disk.
A file is never split over two parts.

### New accounts

**Create accounts automatically** makes up to 20 accounts at a time. A separate tick box on the same step lets an upload make more when the chosen
ones run out of room; it is off by default. Mega accounts are confirmed through a temporary mailbox.
Some of those mail services have public inboxes, where anyone who guesses the address could reset the account's password; the page marks them.
Check that the host allows this before you use it.

### Folder layout

The default layout matches the download folders:

```
{site_name}/{first_username_letter}/{user_username}/{content_type}/{content_value}/{media_type}
```

Click a token to add it. `{part}` is the part number. Files keep their names.

### Metadata

**Include metadata** adds a `metadata.json` to part 1's folder once every part has finished. It lists the posts, messages and stories the
files belong to, with prices, dates and post text, and each file's part, path and original name. Message text is left out. You can add the
same data as a SQLite file, `metadata.db`.

### Re-encoding videos

**Re-encode videos before uploading** saves space on the host. You can use the same quality for every video, or let
[ab-av1](https://github.com/alexheretic/ab-av1) find the best setting for each one by scoring short samples.

Each new file is checked before it goes up. If it isn't smaller, or the check fails, the original is uploaded instead. The page lists only
the encoders your backends have, with how busy their GPUs are.

---

## Follow and manage uploads

The Upload page lists every upload with its progress. Open one to see each part, the file in progress, its speed and the time left.

- **Pause or cancel**: an upload runs as a job, so use the [Jobs](job-management.md) page.
- **Resume stopped parts**: carries on, skipping files that are already up.
- **Open** and **Copy link**: each finished part gets a share link. If one is missing, press **Create missing links**.
- **Delete upload**: deletes the uploaded files from the host and then the upload from the list. This can't be undone. Your local files stay.

If an account fills up part-way, the rest moves to another account with room, or to a new one if you allowed that.

Backend settings for uploads are in the [environment reference](../reference/environment-reference.md#5-uploads).
