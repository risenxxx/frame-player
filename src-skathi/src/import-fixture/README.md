# A Local Storage store Chromium wrote

`leveldb/` is the `Default/Local Storage/leveldb` folder of a temporary Chrome profile (headless, 2026-12-11),
the format WebView2 keeps version 1's `frameplayer.*` keys in. `import_v1.rs` reads it in a test, so the
reader is held to what Chromium writes and not to what the same crate wrote.

A page served on loopback set, in this order:

- `frameplayer.history` = `{"enabled":true,"excluded":["/Фильмы/личное"]}` (not Latin-1, so kept as UTF-16)
- `frameplayer.volume` = `70` (kept as Latin-1)
- `unrelated.key`, and six `unrelated.big*` values of 60 000 characters, which made Chromium write a
  table (`000003.ldb`, Snappy-compressed) rather than leave everything in the log
- `frameplayer.syncName` = `Зритель`

`LOG`, `LOG.old` and `LOCK` are left out: LevelDB does not need them, and the logs name the folder the
profile was in.
