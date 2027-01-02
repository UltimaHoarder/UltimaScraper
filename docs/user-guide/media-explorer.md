# Content Library & Media Explorer

UltimaScraper features an integrated **Content Library** that allows operators to browse, filter, preview, and play back preserved media assets directly within the browser interface.

---

## Exploring Preserved Content

Navigate to **Content** in the primary navigation drawer to enter the media browser:

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│ Filters: [Performer: All ▼]  [Type: Videos ▼]  [Sort: Newest ▼]   [🔍 Search...] │
├──────────────────────────────────────────────────────────────────────────────────┤
│ ┌──────────────┐  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐           │
│ │ [ Video 4K ] │  │ [ Photo HD ] │  │ [ Photo HD ] │  │ [ Video MP4] │           │
│ │              │  │              │  │              │  │              │           │
│ │ @alice       │  │ @alice       │  │ @bob         │  │ @carol       │           │
│ │ "Beach day"  │  │ "Morning..." │  │ "Backstage"  │  │ "Vlog #12"   │           │
│ │ 2026-10-24   │  │ 2026-10-23   │  │ 2026-10-22   │  │ 2026-10-21   │           │
│ └──────────────┘  └──────────────┘  └──────────────┘  └──────────────┘           │
└──────────────────────────────────────────────────────────────────────────────────┘
```

### Filtering & Search Controls

- **Performer Filter**: Restrict the view to one or more specific creators.
- **Media Type Toggles**: Filter by **Photos**, **Videos**, **Audio Clips**, or **Text Posts**.
- **Video Length**: Under **Filters**, set a shortest and longest length in minutes (`0.5` is 30 seconds). Leave either side empty for no limit. Posts and messages match when at least one of their videos is in the range; videos whose length isn't known are left out.
- **Full-Text Caption Search**: Search through post bodies, message text, and image metadata.
- **Date Range Picker**: Locate media captured within specific historical windows.

---

## Content Cards & Media Lightbox

Clicking any content card reveals comprehensive metadata and opens the high-resolution lightbox:

- **Original Post Context**: View the post caption, creation timestamp, like counts, and comments count.
- **File Details**: Displays the local filesystem path, file size, MIME type, resolution, and SHA256 checksum.
- **Direct Actions**:
  - **Open Local Directory**: Shows the exact storage directory on disk.
  - **Re-download / Verify**: Re-verifies file checksum against the database record.
  - **View Content**: Opens the post on OnlyFans or Fansly.
  - **Copy Link**: Copies the post's address on OnlyFans or Fansly.

A card shows up to four media items. When a post or message has more than one, **View all media** opens all of them in a window; click one to view or play it.

### Where a video plays from

1. **The site**: the video streams through the backend while its stored link is valid.
2. **Your downloaded file**: used when the site can't serve the video, continuing from the same position.
3. **The site again**: if the file doesn't play either, the backend fetches the post or message again with an account that can see it, saves it, and retries the video with its new link. If the same video was posted more than once, a free or bought post or message is tried before a locked one. Repeated tries within about five minutes share one request.

Copy-protected (DRM) videos can't be streamed as an ordinary file. Your downloaded copy plays first; without one, the browser plays the protected stream with a licence the site gives your account. That needs Chrome, Edge or Firefox on a computer, opened over HTTPS or on `localhost`, and it fails if the site refuses the licence.

A downloaded file that is known to be damaged is skipped, and played only when all three fail. The player then says where the damage starts. If nothing plays, it says why: the post or message was probably deleted, none of your accounts has access, the site refused the account's login, or the site gave no reason. DRM video plays from the downloaded file first, because the site's copy is encrypted. The third step works for OnlyFans and Fansly.

### Choosing the quality

A protected stream comes in several qualities. The gear button in the player lists them: **Original**, the smaller ones, and **Auto**, which follows your connection and the player's size. Videos start in the original quality. When you pick another, the video plays on from the same position, and later videos start with that quality too, or with the next lower one they have.

Other videos have a single quality, so the button isn't shown for them.

### Thumbnails of protected videos

A protected video that you haven't downloaded gets its thumbnail in one of two ways:

- **From the site**, when its post or message was fetched and the site sent a thumbnail for it.
- **From the video itself**, the first time you play it. A worker asks the site for one extra licence, takes a single frame and saves it. If that fails, it isn't tried again for a day.

Browsing alone never asks the site for a licence, so a video without either shows no thumbnail until you play it. Reload the page to see a new one.

Chats shows and plays protected videos the same way. Ones in a message you haven't bought stay locked.

### Damaged video files

A video can be damaged on disk and still have the right size. UltimaScraper checks for this:

- **When you play a video**, its downloaded file is checked in the background. The result is kept until the file changes.
- **When a video is downloaded**, before it counts as finished. A damaged one is downloaded once more, and fails if the new copy is damaged in a different place.

If the site has a working link, a damaged file is replaced on its own: a fresh copy is downloaded next to it through the account's proxy and checked. It takes the old file's place only when it is sound and no smaller. Otherwise your file stays as it was. A file that is broken in the same place on the site is left alone.

The check reads H.264 and HEVC video in MP4, M4V and MOV files, and needs `ffprobe`, which comes with FFmpeg. It finds broken structure, not damage that only garbles the picture. Images and audio aren't checked. DRM videos are checked when you play them, but not when they are downloaded, and they aren't replaced. Replacing works for OnlyFans and Fansly.

---

## Protected Media & Widevine DRM Decryption

Certain premium platforms distribute video content encrypted with **Widevine Content Decryption Modules (DRM)**:

1. **Automated Decryption**: During scrape jobs, if a stream is encrypted (CENC / Widevine), workers extract the PSSH header, request licensing keys from the platform, and automatically decrypt video and audio streams using `ffmpeg` and decryption binaries.
2. **Device Registration**:
   - Navigate to **Settings → DRM Devices**.
   - Choose the two files of your Widevine device dump on the backend's disk: the client ID blob (often `client_id.bin`) and the private key (often `private_key.pem`). They must come from the same dump.
   - Save, then restart the backend: download workers read the files when they start.
   - Backends that use the same settings share these paths. One that doesn't have a file at its path looks for the same file name in its own `ultima_scraper_verse/drm_device` config folder.

---

## Filesystem Storage Layout

Media files are organized deterministically across your configured storage drives:

```
{USR_STORAGE_PATH}/
└── {site}/
    └── {performer_username}/
        ├── Posts/
        │   ├── Images/
        │   │   └── 2026-10-24_102938475_photo_01.jpg
        │   └── Videos/
        │       └── 2026-10-24_102938476_video_01.mp4
        ├── Messages/
        │   └── 2026-10-20_983746281_attachment.mp4
        └── Stories/
            └── 2026-10-24_109283746_story.jpg
```
