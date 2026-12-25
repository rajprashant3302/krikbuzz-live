# Krikbuzz Live

A live cricket match centre for phones. Every ball reaches every fan as it is bowled, fans call the runs in the next over, talk in the stands, and ask the match questions that are answered from the scorebook.

A built-in simulator bowls the match `demo` forever, one ball every 2.6 seconds, with made-up teams and players.

**Live link:** https://krikbuzz-live-410t.onrender.com

How it is built, the data model and the trade-offs are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Setup

You need Node 22.18 or newer. There is no database to install: without a `DATABASE_URL` the server uses an embedded Postgres (PGlite) in `./data`.

```sh
npm install
cp .env.example .env     # gives you the test logins below
npm run build
npm start                # http://localhost:4000
```

For development, `npm run dev` serves the client on http://localhost:5173 with reloading.

To run two instances behind nginx with Postgres and Redis:

```sh
docker compose up --build    # http://localhost:8080
```

### Settings

Every setting is optional and explained in [`.env.example`](.env.example). These matter most:

| Variable | What it does |
| --- | --- |
| `DATABASE_URL` | Postgres connection. Needed when deployed, or data is lost with the container. |
| `REDIS_URL` | Links several instances together. |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` | Turns the AI on. With several, the next is used when one runs out of quota. Leave the `_MODEL` settings empty to have a model picked for you. |
| `JWT_SECRET` | Signs login tokens. Generated and stored in the database if missing. |
| `ADMIN_*`, `TEST_FAN_*` | Accounts created at startup. |

Without an AI key the app still works: commentary comes from templates, "Ask the match" understands common questions by keyword, and chat is moderated by a word list. `GET /api/status` shows which provider is in use.

## Test logins

These work with the values in `.env.example`:

| Role | Email | Password |
| --- | --- | --- |
| Fan | `fan@krikbuzz.local` | `cover-drive` |
| Admin | `admin@krikbuzz.local` | `third-umpire` |

An admin finds buttons to bowl a wicket, six and so on under the account icon. That is the only extra power the role has. A deployed site may use a different admin password.

## Feature status

| | Feature | Status | How it was checked |
| --- | --- | --- | --- |
| M1 | Sign up, log in, fan and admin roles | Done | Tests, including forged tokens and a `role` sent at sign-up |
| M2 | Numbered balls, correct scoreboard | Done | Independent recount of 60 simulated matches |
| M3 | Realtime and replay | Done | 50 clients, slowest ball 37 ms with a local database, no gaps, all replays correct |
| M4 | Predictions and leaderboard | Done | Tests, including calls racing the first ball of an over |
| M5 | Chat, rate limit, moderation | Done | Tests, and by hand with Gemini |
| M6 | Commentary and Ask the match | Done | Tests with a fake model that lies, hangs and fails, and by hand with Gemini |
| M7 | Mobile UI, states, accessibility basics | Done | Browser checks from 320 px to 1440 px. Not yet tried with a real screen reader |
| G1 | Two instances with Redis | Done | Load test across both, and killing the one that bowls |
| G2 | Innings summary with 3 highlights | Done | Tests and browser. The AI version has not been watched live, only its fallback |
| Bonus | Works offline, installable | Done | Browser with the network cut, then restored |
| Bonus | Wicket notifications | Built | Subscribing is tested. Delivery to a real phone is not |
| Bonus | Voice questions | Built | Needs a browser with speech recognition, such as Chrome. Not tried on a real phone |

## Checks

```sh
npm test                 # unit and contract tests against a real server and database
npm run typecheck
npm run load -- https://your-app.example 50 40
```

`npm run load` connects 50 fans for 40 seconds, cuts a fifth of them off part way, and fails if any ball is late, missing, repeated or out of order.

## API

Errors look like `{ "error": { "code", "message" } }`. Send the token as `Authorization: Bearer <token>`.

| Route | Notes |
| --- | --- |
| `GET /api/health` | `{ "status": "ok" }` |
| `POST /api/auth/signup`, `/login` | `{ token, user }` |
| `GET /api/matches`, `/api/matches/demo` | Score, chase, and `nextOver`, the over open for predictions |
| `GET /api/matches/demo/balls?since=<seq>` | Every stored ball after `seq`. Without `since`, the match in progress |
| `GET /ws?matchId=demo&since=<seq>` | Missed balls, then `{"type":"live"}`, then live balls. Also carries `commentary`, `chat`, `over`, `leaderboard`, `summary` and `viewers` |
| `POST /api/matches/demo/predictions` | `{ innings, over, bucket }`. 409 if the over has started or you already called it |
| `GET /api/matches/demo/leaderboard?scope=match` | All time without `scope` |
| `POST /api/matches/demo/chat` | 422 if blocked, 429 after 5 messages in 10 seconds |
| `POST /api/matches/demo/ask` | `{ answer, answered, basedOn }` |
| `POST /api/matches/demo/simulate` | Admin only. `{ outcome }` is `dot`, `single`, `four`, `six`, `wicket`, `wide`, `no-ball`, or missing for a normal ball |

`over` counts from zero everywhere in the API, the way "14.3" does. The app shows it as "Over 15".

## Decisions worth knowing

- **A prediction can be placed for any over that has not started**, not only the very next one. The app only offers the next.
- **An innings that ends mid-over still settles that over** on the runs scored. Overs never bowled are void.
- **Ball history is kept for the last six matches** (`KEEP_ROUNDS`), because the demo bowls about 33,000 balls a day. Results, predictions and chat are kept. The WebSocket `hello` message gives `firstSeq`, the oldest ball available.
- **Wickets on a free hit** can only be run outs.

## Deploying

The `Dockerfile` serves the API, WebSocket and client from one port. Give it a Postgres `DATABASE_URL` and the admin variables. Use a host that does not put the app to sleep, since the match must always be on, and make sure WebSockets are allowed. `render.yaml` sets this up on Render and asks for a database URL and keys.

## AI usage log

Directed by Prashant Raj and used claude as helper.

- **Prashant Raj** set the product direction (mobile-first, animated, not template-looking), tested the app, reported problems with the database login and the desktop scrollbars, asked for design changes, set up Supabase, Redis, Gemini and Groq, and deployed the app on Render.
- **Claude Code** redesigned and built the frontend UI, including the tin scoreboard look and its animations. It also wrote the tests and the first drafts of the docs.
- **In the app, Groq**  writes commentary and innings summaries, routes unusual questions and moderates chat. Gemini was used during development, and either can be switched on with a key. Code checks the numbers and player names the model writes and falls back to a template if they are not in the ball data. See [ARCHITECTURE.md](ARCHITECTURE.md#how-the-ai-is-stopped-from-inventing-statistics).

## Layout

```
shared/    types, squads, and the scorecard reducer used by server, client and tests
server/    API, WebSocket hub, match engine, AI
web/       React client
scripts/   dev runner and load test
```
