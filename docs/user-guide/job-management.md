# Job Execution & Diagnostics

The **Jobs** page is where you queue scrapes and downloads, watch them run, and find out why a file didn't download.

---

## Creating a Job

Click **New job** on the Jobs page. The job builder opens with two tabs: **Build from Tasks** and **Use Template**.

![The job builder: job details, schedule and the task queue](../assets/screenshots/job-creator.png)

1. **Job Details**: name the job. Tick **Save as template** to reuse the setup later from **Use Template**.
2. **Task Builder**: pick a task type, fill in its fields and click **Add Task to Queue**. Add as many tasks as you
   like; the **Task Queue** on the right lists them.
3. **Schedule** (optional): tick **Enable scheduling** to run the job once at a set time, every few minutes, hours
   or days, or on a cron expression.

The backend lists its task types, each with a short description:

| Task type | What it does |
|---|---|
| **Scrape User Profile** | Scrapes a creator's profile and the content types you pick (Posts, Messages, Stories, Highlights, Archived Posts, Profile), and downloads their media unless you turn **Download Media** off. |
| **Scrape Paid Content** | Scrapes purchased posts and messages from an account's paid feed, optionally for one creator. |
| **Download Media** | Downloads the media of content that is already in the archive. |
| **Refresh Subscriptions** | Updates the list of active subscriptions for every account on a site. |

Tasks that use an account let you choose one under **Auth Account**, or **All active auths**, which repeats the task
for each active account.

When a creator's task names no account and several of your accounts follow that creator, it uses the creator's
preferred account if one is set and still active. Otherwise it uses the account whose subscription runs longest, and
on a tie the one with the lowest ID. The backend sets the preferred account with `PUT /users/{user_id}/preferred-auth`
and `{"auth_id": ...}`; `null` clears it.

You can also start a job from the **Users** and **Subscriptions** pages: select creators and click **Scrape**, or use
**Download** on a creator's card.

### Video covers

A scrape can save each video's cover image, for media servers and file browsers. Turn on **Save video covers** in the
backend's download settings: under **System Fleet**, open a drive and its **Download Settings**, or
**Storage & Formats** in the backend's **Node Configuration**. It is off by default.

- Covers go in a `Covers` folder next to `Videos` and are named by media ID, such as `9000000009.jpg`. If your directory
  format doesn't use `{media_type}`, they go in the same folder as the videos.
- They are saved while the scrape runs, so it works with **Download Media** off. To get covers for videos you already
  have, scrape the creator again; covers that are already there are skipped.
- Only videos the account can watch get one. A cover that can't be fetched is noted in the log and doesn't fail the job.
- OnlyFans, LoyalFans, Privacy and DarkFans provide covers. Fansly isn't supported yet.

### Repeating jobs

A job scheduled **Run every…** or with a cron expression repeats. Each run is its own job in the table, and the next
one appears, waiting for its time, as soon as the current one finishes.

- Runs never overlap. If a run takes longer than the interval, the times it missed are skipped, and the next run
  starts at the following scheduled time.
- An interval counts from the previous scheduled time, not from when the run finished. With **Start immediately,
  then repeat**, the first run starts at once.
- Cron expressions use UTC. For example, `0 3 * * *` runs at 03:00 UTC every day.
- A job repeats at most every 5 minutes. A shorter interval, or a cron expression that fires more often, is
  refused.
- A failed run doesn't end the series: the next one is still scheduled.
- To stop a repeating job, cancel its running or waiting run. Pausing the waiting run holds the series. If its time
  passes while it's paused, it runs once when you resume it.
- Each run repeats the tasks you created the job with. A task set to **All active auths** keeps the accounts that
  were active when you created the job, so create the job again after adding an account. A **Refresh
  Subscriptions** task still fetches the current subscriptions on every run.

---

## The Jobs Table

![The Jobs table: queued, running, completed and cancelled jobs with their progress](../assets/screenshots/jobs.png)

The table updates live. Search by job name, ID, creator or owner, filter by status with the tabs (**Running**,
**Queued**, **Failed**, **Completed**, **Cancelled**, **Deleting**), and choose which columns to show with
**Columns**. Tick jobs to delete several at once.

### Job states

- **Queued**: the job is waiting for a worker.
- **Running**: workers are scraping and downloading.
- **Completed**: every task finished. Some files may still have failed; the **Errors** tab lists them.
- **Failed**: one or more tasks failed.
- **Cancelled**: you stopped the job.

If a worker crashes mid-job, its tasks go back in the queue and another worker picks them up.

---

## Job Details

Click a job to open its details. The header shows the creator, progress, task counts and run time. Four tabs follow:

- **Pipeline**: every task in the job, with its status and progress. Search and filter the tasks by type.
- **Diagnostics**: charts of the job's run, such as tasks over time and throughput. **Compare** sets it against an
  earlier run, and **Copy Markdown Report** copies a summary to paste into an issue.
- **Errors**: every failed task and file, grouped by cause.
- **Config**: the job's settings and task parameters.

### The Errors tab

![The Errors tab: failed files grouped by cause, with the host, HTTP status and diagnosis for each](../assets/screenshots/job-errors.png)

The tab's title shows how many errors the job recorded. On the left, **Cause groups** sorts them by cause, such as an
expired signed URL, a transfer failure, content the creator removed, or a size mismatch. Pick a group to see only
those files.

**Affected evidence** lists every failed file. Each one shows:

- the post and media IDs, and where the file would have been saved;
- the cause and the error message;
- the HTTP status, the host the file came from, and a diagnosis when there is one;
- the source URL. **Inspect evidence** opens the raw record.

A download task keeps its first failed files in its report. When it failed more than that, a
**Load N more failed files** button pages in the rest.

**Recovery plan** explains what a retry would cover. **Create retry job** queues a new job for the failed tasks, or
for every task when none failed outright. **Copy summary** copies a text summary of the errors.
