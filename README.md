# Krikbuzz Live

A live cricket match centre for phones. Every ball reaches every fan as it is bowled, fans call the runs in the next over, talk in the stands, and ask the match questions that are answered from the scorebook.

A built-in simulator bowls the match `demo` forever, one ball every 2.6 seconds, with made-up teams and players.

## Run it

You need Node 22.18 or newer. There is nothing else to install: without a `DATABASE_URL` the server uses an embedded Postgres (PGlite) in `./data`.

```sh
npm install
cp .env.example .env     # optional: admin account, AI key
npm run build
npm start                # http://localhost:4000
```

For development, `npm run dev` serves the client on http://localhost:5173 with reloading.

To run two instances behind nginx with Postgres and Redis:

```sh
docker compose up --build    # http://localhost:8080
```

### Settings

All are optional. `.env.example` lists every one.

| Variable | What it does |
| --- | --- |
| `DATABASE_URL` | Postgres connection. Needed when deployed, or data is lost with the container. |
| `REDIS_URL` | Links several instances together. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Creates the admin account at startup. |
| `GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` | Turns the AI on. With several, the next is used when one runs out of quota. |
| `JWT_SECRET` | Signs login tokens. Generated and stored in the database if missing. |

Without an AI key the app still works: commentary comes from templates, "Ask the match" understands common questions by keyword, and chat is moderated by a word list. `GET /api/status` shows which provider is in use.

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

How it works, and what breaks first at 100,000 fans: [docs/architecture.md](docs/architecture.md).

## Deploying

The `Dockerfile` serves the API, WebSocket and client from one port. Give it a Postgres `DATABASE_URL` and the admin variables. Use a host that does not put the app to sleep, since the match must always be on, and make sure WebSockets are allowed. `render.yaml` sets this up on Render and asks for a database URL and keys.

## Layout

```
shared/    types, squads, and the scorecard reducer used by server, client and tests
server/    API, WebSocket hub, match engine, AI
web/       React client
scripts/   dev runner and load test
```
