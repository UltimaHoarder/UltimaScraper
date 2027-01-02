# WebUI translations

`catalogs/en.ts` is the source. Every other file in `catalogs/` has the same keys
with translated wording; `npx tsc -b` fails when one is missing a key, and
`tests/unit/i18n.test.tsx` fails when one drops or renames a `{placeholder}`.

## Using a string

```tsx
const { t } = useI18n();          // re-renders the component when the language changes
t('settings.page.title');
t('confirmDialog.historyRows', { count: rows, table });  // numbers are grouped per language
```

Code outside React (document titles, helpers) can import `t` directly from
`i18n.ts`; it reads the current language each time it is called.

A message that depends on a count is an object of plural forms (`one`, `other`,
and `few` or `many` where a language needs them). `t` picks the form with
`Intl.PluralRules` from the `count` parameter. Languages without plurals, such as
Japanese and Chinese, give only `other`.

## Adding a screen

1. Add its strings to `en.ts` under a key named after the screen.
2. Add the same keys to every other catalogue. The type check lists any you missed.
3. Replace the literals in the component with `t(...)`.

Product names (UltimaScraper, Ultima Atlas, Mass Profile Scraper), protocol
names and values that come from a backend stay as they are.

## Adding a language

Add an entry to `LOCALES` in `locales.ts`, a catalogue file, and a loader in
`i18n.ts`. Leave `reviewed: false` until a fluent speaker has checked the
wording. Settings shows readers of an unreviewed language a notice saying the
translation is a draft.

## Status

The zh-CN, ja, hi, es, de and fr catalogues are machine drafts awaiting review.
Translated so far: navigation and page titles, the Atlas shell, the startup and
error screens, the confirmation dialog, every Settings tab, the Dashboard, the
Jobs list and creator, the whole job details window (Pipeline, Diagnostics,
Errors and Config tabs, file report), and the ETA, duration and time-ago helpers.

Still English on purpose: the Markdown diagnostics export and the narrative it
copies (bottleneck analysis, historical comparison verdicts, telemetry phases,
proxy primary-issue text), so the shared record stays in one language. Also
still English: task type names from `taskTypeLabel`, text sent by the backend,
and every other screen.

Chart series names are translated, so a series that needs its area filled sets
`area: true` instead of being matched by name.

## Scraped text

Bios, captions and chat messages come from the sites in whatever language their
authors wrote them. They are not in these catalogues. `TranslatableText`
(`src/features/content-translation`) detects their language in the browser and
shows them in the interface language, with "Show original" next to them.
Nothing translated is stored. Chrome's built-in translator runs where it
answers; other browsers run Firefox's offline engine (Bergamot) in a worker,
with models the WebUI server mirrors from Mozilla (see
`public/translations/README.md`). Readers turn it off under Settings →
Appearance.
