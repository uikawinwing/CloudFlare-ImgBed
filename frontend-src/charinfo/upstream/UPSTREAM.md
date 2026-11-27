# CharInfo editor core provenance

These TypeScript files originate from
https://github.com/uikawinwing/CharInfo-Manager, stable `main` release v0.3.4,
commit `cea832c574794c78870f0547811aa203bc3174df`.

- `characterProfile.ts`: `src/char_info_shared/characterProfile.ts`
- `legacyVisualProfile.ts`: `src/char_info_shared/legacyVisualProfile.ts`
- `remoteMediaUrl.ts`: `src/char_info_shared/remoteMediaUrl.ts`
- `LICENSE`: upstream repository root license, preserved verbatim

These sources preserve the retired editor's profile format, validation,
managed EJS generation and safe legacy parsing. Tests import the sources
directly. For offline use, `deploy/worker/build-charinfo-editor.js` bundles
the browser core and its licenses under `build/charinfo-archive/`, outside
the published assets. SillyTavern host APIs and chat-variable execution
are not included.

Local security and round-trip patches:

- `characterProfile.ts` validates thumbnail URLs even when local sources are
  empty, and excludes the profile JSON payload when detecting duplicate
  `const profile =` assignments.
- `legacyVisualProfile.ts` limits automatic migration to a complete bare static
  call or a standalone ordinary EJS block containing only that call. Mixed code,
  quoted/commented examples and ambiguous additional legacy references are
  rejected without editing the source.

These two files intentionally differ from the pinned upstream commit;
`remoteMediaUrl.ts` and `LICENSE` remain unchanged.
