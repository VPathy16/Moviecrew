# MovieCrew for iOS and Android

The phone app: pick a genre, a format and a director style, then build the
film on a timeline: generate an opening shot, extend it before and after,
trim and reorder. One Expo (React Native) codebase builds both apps.

The app needs no server. People type their own OpenRouter key (shots and
pictures) and Anthropic key (the crew's planning, coming next) on the Keys
screen; the keys stay in the phone's keychain and go only to their provider.
Films, timelines and downloaded shots are kept on the phone.

## Run it

```bash
npm install
npm run android    # or: npm run ios, npm run web
```

The browser build is a preview for development: it keeps data in local
storage and can't keep downloaded videos between visits.

## Build an APK

```bash
npx expo prebuild --platform android --clean
cd android && ./gradlew assembleRelease
# android/app/build/outputs/apk/release/app-release.apk
```

That APK is signed with the template's debug key: fine to install and test,
not for the Play Store.

## Layout

| Path | What lives there |
| --- | --- |
| `src/app/` | Screens (Expo Router): `settings` (keys), `new/` (new-film flow), `film/[id]/` (timeline, generate, trim) |
| `src/design/tokens.ts` | Every colour, size, font and motion value. Screens use no literals |
| `src/components/` | The design system: `IconButton`, `Button`, `SelectableCard`, `StepScaffold`, timeline parts |
| `src/api/` | React Query hooks over the on-phone store, zod schemas, bundled catalogue snapshot |
| `src/local/` | The on-phone store: films and timelines (`films.ts`), generation jobs and their runner (`jobs.ts`), video files and frame grabs (`media.ts`), keys (`keys.ts`). `*.web.ts` are the browser versions |
| `src/providers/` | OpenRouter and Anthropic, called with the person's key |
| `src/lib/` | Pure logic with node tests: timeline edits (`sequence.ts`, same rules as `moviecrew/sequence.py`), model choice and prices (`videoModels.ts`, `generate.ts`), OpenRouter shapes (`videoJobs.ts`) |

## Rules

- Icon-only controls are `IconButton` and always carry an `accessibilityLabel`.
- Timeline changes go through `commit` in `src/local/films.ts`, one at a time per film, with a revision check.
- The genre, format and director catalogue is owned by `moviecrew/catalogue.py`.
  After changing it, run `npm run snapshot` so the app ships the new copy.

## Checks

```bash
npm run typecheck
npx @expo/agent-cli lint
npm test
```
