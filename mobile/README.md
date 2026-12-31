# MovieCrew for iOS and Android

The phone app: say what the film is about and pick a look. Claude writes the
scenes and shots, every shot is drawn as a still, and the stills you tick
become video on a timeline, where you try shots again, add to them, trim,
reorder and export. One Expo (React Native) codebase builds both apps.

The app needs no server. People type their own OpenRouter key in
Settings; it pays for the writing, the pictures and the video. An Anthropic
key is optional and takes over the writing. Keys stay in the phone's keychain
and go only to their provider.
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
| `src/app/` | Screens (Expo Router): `settings` (keys), `library` (people, places and objects), `new` (the one question), `play` (full screen), `film/[id]/` (`story` is the picture board, then shot, timeline, cast, generate, motion, swap, trim, export) |
| `src/design/tokens.ts` | Every colour, size, font and motion value. Screens use no literals |
| `src/components/` | The design system: `Text`, `Button`, `IconButton`, `Poster`, `FilmCard`, `PickSheet`, timeline parts |
| `src/api/` | React Query hooks over the on-phone store, zod schemas, bundled catalogue snapshot |
| `src/local/` | The on-phone store: films and timelines (`films.ts`), generation jobs, their queue and runner (`jobs.ts`), the run that turns an idea into pictures (`board.ts`), video files and frame grabs (`media.ts`), finished films (`exports.ts`), the story and the run that writes it (`story.ts`), library entries and casting (`library.ts`), movements from the camera and gallery (`motion.ts`), keys (`keys.ts`). `*.web.ts` are the browser versions |
| `modules/film-video/` | Our native module: exact frame stills, film export (Media3 on Android, AVFoundation on iOS) and cutting poster figures off a flat ground |
| `src/providers/` | OpenRouter and Anthropic, called with the person's key. Anthropic is plain HTTP because its SDK doesn't support React Native |
| `src/lib/` | Pure logic with node tests: timeline edits (`sequence.ts`, same rules as `moviecrew/sequence.py`), model choice and prices (`videoModels.ts`, `generate.ts`), OpenRouter shapes (`videoJobs.ts`), the library, casting and reference pictures (`library.ts`), the crew's prompts and shot list (`story.ts`), prompts for stills and posters (`board.ts`), poster lettering (`lettering.ts`), Claude's streamed replies (`claudeStream.ts`), copying a movement and replacing a person (`motion.ts`) |

## From idea to video

`makeBoard` writes the story, draws the cast, then a still per shot (each from
its cast's pictures and the still before it), then the leads for the poster.
Each step is saved as it lands, so running it again only does what is missing.
A video starts on its shot's still as `first_frame`. Ticked shots wait in a
queue on the phone and two run at a time, because OpenRouter holds the price
of every running shot against the balance. Waiting shots are sent only while
the app is open.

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
