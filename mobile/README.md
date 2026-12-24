# MovieCrew for iOS and Android

The phone app: pick a genre, a format and a director style, let Claude write
the scenes and shot list (or skip it), then build the film on a timeline: generate an opening shot, extend it before and after,
trim, reorder, and export the film on the phone. One Expo (React Native) codebase builds both apps.

The app needs no server. People type their own OpenRouter key (shots and
pictures) and Anthropic key (the crew, which writes the story) on the Keys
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
| `src/app/` | Screens (Expo Router): `settings` (keys), `library` (people, places and objects), `new/` (new-film flow), `film/[id]/` (timeline, story, cast, generate, motion, swap, trim, export) |
| `src/design/tokens.ts` | Every colour, size, font and motion value. Screens use no literals |
| `src/components/` | The design system: `IconButton`, `Button`, `SelectableCard`, `StepScaffold`, timeline parts |
| `src/api/` | React Query hooks over the on-phone store, zod schemas, bundled catalogue snapshot |
| `src/local/` | The on-phone store: films and timelines (`films.ts`), generation jobs and their runner (`jobs.ts`), video files and frame grabs (`media.ts`), finished films (`exports.ts`), the story and the run that writes it (`story.ts`), library entries and casting (`library.ts`), movements from the camera and gallery (`motion.ts`), keys (`keys.ts`). `*.web.ts` are the browser versions |
| `modules/film-video/` | Our native module: exact frame stills and film export (Media3 on Android, AVFoundation on iOS) |
| `src/providers/` | OpenRouter and Anthropic, called with the person's key. Anthropic is plain HTTP because its SDK doesn't support React Native |
| `src/lib/` | Pure logic with node tests: timeline edits (`sequence.ts`, same rules as `moviecrew/sequence.py`), model choice and prices (`videoModels.ts`, `generate.ts`), OpenRouter shapes (`videoJobs.ts`), the library, casting and reference pictures (`library.ts`), the crew's prompts and shot list (`story.ts`), Claude's streamed replies (`claudeStream.ts`), copying a movement and replacing a person (`motion.ts`) |

## Keeping a cast the same

The library holds people, places and objects for every film, each with a
picture (a photo, or one drawn by Nano Banana 3) and a description. A film's
`cast` maps the story's part ids to library entries. Claude is told who is
already cast, and the library's description always wins over Claude's.

A shot that starts on a new picture sends up to six library pictures as
`input_references`, numbered in the prompt. A shot that continues a clip
sends none, because OpenRouter ignores references once a frame is pinned.
OpenRouter doesn't say which models keep to references, so the list in
`src/lib/library.ts` is kept by hand, like the studio's.

## Videos sent to models

OpenRouter takes a video inside the request only for the Gemini Omni models;
every other model needs a public web address. So:

- A shot made in the app goes to any model through OpenRouter's own signed
  link, for as long as OpenRouter keeps its copy.
- With Cloudflare R2 keys in Settings (the studio's `MOVIECREW_S3_*` values),
  a recording or an older shot is uploaded to that bucket under `phone/`. The
  model gets a private link that lasts an hour, and the file is deleted when
  the shot is done. `src/lib/storage.ts` signs the links.
- Without those keys a recording goes only to Gemini Omni, inside the request.

The R2 keys are the person's own, kept like the other keys. Never build a
bucket's keys into the app: anyone with the APK could read them.
`src/lib/motion.ts` decides which models are offered.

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
# with a device or emulator connected
cd android && ./gradlew :film-video:connectedDebugAndroidTest
```
