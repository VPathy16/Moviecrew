# MovieCrew for iOS and Android

The phone app: pick a genre, a format and a director style, tell the crew
the idea, and see what it will cost before anything renders. One Expo
(React Native) codebase builds both apps; it talks to the MovieCrew server
(`moviecrew/portal`), which does the planning and calls the models.

## Run it

```bash
npm install
npm run ios        # or: npm run android, npm run web
```

The app expects the studio at `expo.extra.apiBaseUrl` in `app.json`
(`http://127.0.0.1:8000` by default). On a real phone, set it to an address
the phone can reach, such as your Tailscale address (see `../docs/phone.md`).

## Layout

| Path | What lives there |
| --- | --- |
| `src/app/` | Screens (Expo Router). `new/` is the new-film flow, `film/[id]` the planning screen |
| `src/design/tokens.ts` | Every colour, size, font and motion value. Screens use no literals |
| `src/components/` | The design system: `IconButton`, `Button`, `SelectableCard`, `StepScaffold`, … |
| `src/api/` | Typed client (`client.ts`), zod schemas, React Query hooks, bundled catalogue snapshot |
| `src/state/` | The new film's picks (zustand) |
| `src/lib/` | Pure logic with tests (`pricing.ts`) |

## Rules

- Icon-only controls are `IconButton` and always carry an `accessibilityLabel`.
- Every API response is validated by its schema in `src/api/schema.ts`.
- The genre, format and director catalogue is owned by `moviecrew/catalogue.py`.
  After changing it, run `npm run snapshot` so the app ships the new copy.

## Checks

```bash
npm run typecheck
npx @expo/agent-cli lint
npm test
```
