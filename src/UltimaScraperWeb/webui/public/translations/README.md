# Offline translation files

Used by `src/features/content-translation` in browsers without Chrome's
built-in Translator API.

| File | Source | Licence |
| --- | --- | --- |
| `bergamot-translator.js` | Firefox `toolkit/components/translations/bergamot-translator/`, bergamot-translator v0.6.0+eea6e5a8 (engine major version 4) | MPL-2.0, `LICENSE-bergamot` |
| `cld-worker.js`, `cld-worker.js.mem` | Firefox `toolkit/components/translations/cld2/` (CLD2 language detector) | Apache-2.0, `LICENSE-cld2` |
| `bergamot.worker.js` | Ours, modelled on Firefox's `translations-engine.worker.js` | |

The engine's wasm and the language models are not here. The WebUI server
mirrors them from Mozilla's Remote Settings (`ultima_webui_server/translations.py`)
and serves them at `/webui/api/v1/translations/`. When updating the glue,
keep its major version in step with `ENGINE_MAJOR_VERSION` there.
