# Architecture

One Node process serves the React client, the HTTP API and the WebSocket. Postgres holds everything that must survive. Redis is only needed to run more than one instance.

## Diagram

```mermaid
flowchart LR
  phone["React client<br/>scorecard folded from balls<br/>last 'seq' remembered"]
  subgraph node["Node instance (one or more)"]
    api["HTTP API<br/>auth, predictions, chat, ask"]
    hub["WebSocket hub<br/>last 800 balls in memory"]
    engine["Match engine + simulator<br/>runs on the lease holder only"]
    bus["Event bus"]
    after["After-ball work<br/>commentary, summary, push"]
  end
  pg[("Postgres")]
  redis[("Redis<br/>pub/sub, rate limits")]
  llm["Gemini / Groq / OpenRouter"]

  phone -- "REST" --> api
  phone <-- "/ws?since=seq" --> hub
  api --> pg
  api -- "chat" --> bus
  engine -- "1. store ball, one statement" --> pg
  engine -- "2. publish" --> bus
  bus --> hub
  bus <--> redis
  engine -- "3. never waited for" --> after
  after --> llm
  after -- "line for ball 'seq'" --> bus
  api -- "route a question, moderate" --> llm
  hub -- "older balls" --> pg
```

**One reducer.** `shared/scorecard.ts` folds balls into a scorecard. The server uses it to decide what to bowl next and to answer questions, the browser uses it to draw the screen, and the tests check it against an independent recount over 60 matches. There is no second place where a score is worked out.

## Data model

```mermaid
erDiagram
  matches ||--o{ balls : has
  matches ||--o{ predictions : has
  matches ||--o{ chat_messages : has
  matches ||--o{ summaries : has
  matches ||--o{ results : has
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes
  users ||--o{ push_subscriptions : owns

  matches { text id PK "demo" }
  matches { int last_seq "highest stored ball" }
  matches { int current_over "with round, innings: the lock position" }
  matches { text leader "instance that bowls" }
  matches { timestamptz lease_until }
  balls { text match_id PK }
  balls { int seq PK "no gaps" }
  balls { int round "which loop of the demo" }
  balls { jsonb payload "the delivery as sent to fans" }
  balls { text commentary "filled in later" }
  users { int id PK }
  users { text email UK }
  users { text password_hash "scrypt" }
  users { text role "fan or admin" }
  predictions { text match_id PK }
  predictions { int round PK }
  predictions { int innings PK }
  predictions { int over_no PK }
  predictions { int user_id PK }
  predictions { int bucket "0, 1 or 2" }
  predictions { text status "open, scored, void" }
  predictions { int points "10, 3 or 0" }
  chat_messages { int id PK }
  chat_messages { text text }
  summaries { int round PK }
  summaries { int innings PK }
  summaries { jsonb highlights "three" }
  results { int round PK }
  results { jsonb data }
  push_subscriptions { text endpoint PK }
```

- **Balls are the only record of play.** There is no stored score, so there is none to go out of step. A ball does carry the score after it, for clients that join midway.
- **`round`** exists because `demo` loops: over 3 of the first innings happens in every match, and calls for it must not collide.
- A `settings` table (not drawn) holds the generated token secret and push keys, so all instances share them.

The schema is in `server/src/db.ts` and is created at startup.

## How a reconnecting fan gets missed balls

1. Each ball gets its `seq` from the `UPDATE` on the match row, in the same SQL statement that stores it. It is sent only after the commit, so any ball a fan has seen can be read back.
2. The client remembers the last `seq` it applied and reconnects with `since=<seq>`.
3. The hub sends every ball after that, from memory if recent, otherwise from Postgres. If it had to read the database, it then tops up from memory.
4. The top-up and joining the live list happen in one synchronous step (`Hub.join`). Node cannot run anything between them, so no ball can slip through or be sent twice.
5. The reducer ignores any `seq` it has already applied.

The same idea protects instances from each other. Redis pub/sub does not guarantee delivery, so if a hub sees `seq` jump it reads the missing balls from Postgres before going on. Non-bowling instances also compare their `seq` with the database every second.

Phones often lose signal without closing the socket. The client drops a connection that has been silent for 9 seconds. Reconnect delays are randomised, so a restart does not bring everyone back at once.

## How two instances share one match

The instance whose id is on the match row bowls. The `UPDATE` that stores a ball checks that id, checks the expected `seq` and renews a 6 second lease. If an instance dies, another takes the lease, rebuilds the scorecard from stored balls and carries on. On a normal shutdown the lease is handed over at once.

## Predictions

Placing a prediction takes a share lock on the match row and checks its position. Storing a ball updates that row. So either the prediction commits before the over's first ball, or it sees that the over has begun and is refused. The primary key `(match, round, innings, over, user)` stops doubles. Points are written by the statement that stores the over's last ball. That statement does everything in one round trip, so a database in another region costs one delay per ball and not five.

## How the AI is stopped from inventing statistics

**Ask the match.** The model never writes the answer. A question becomes a choice from a fixed list of lookups (`server/src/ask.ts`), by keyword for common questions and by the model for the rest. The chosen lookup writes the sentence from the scorecard. The model's output is a lookup name and a player from the two squads, both checked, so there is nowhere to put a made-up number. If nothing fits, the question is refused. That also limits prompt injection: the worst it can do is pick the wrong lookup.

**Commentary and summaries.** Here the model does write. It gets only the facts of the ball or innings, and `server/src/grounding.ts` then checks that every number (digits or words) and every player it mentions is in those facts. A line that fails is replaced by a template. The limit of this check is that it covers numbers and names, not adjectives.

Commentary is queued after the ball has been sent, so a slow or dead model only delays its own line. Requests are batched, and stop when nobody is watching, to stay within free quotas.

**Moderation.** A word list that undoes common disguises runs first, then the model looks for abuse with no bad words in it. If the model does not answer in 2.5 seconds the message is allowed, because the list has already passed it. That is a choice for a fast chat, and it means a model outage lowers the protection to the list.

## Trade-offs

| Choice | What it gives | What it costs |
| --- | --- | --- |
| Balls as the source of truth, folded by shared code | Replay, offline scorecard, crash recovery and answers all agree | The client downloads the match so far when it opens (about 250 balls at most, compressed) |
| Store, then send | A fan never sees a ball that could be lost | Each ball waits for one database trip. With the database 180 ms away, the slowest took 321 ms in a load test |
| Database lease to pick the bowler | No extra service, and two bowlers are impossible | About 6 s without a ball if the bowling instance is killed outright. Normal restarts have no gap |
| Redis is optional | One instance runs with nothing but Postgres | Rate limits are per instance when Redis is missing |
| Embedded Postgres for development and tests | `npm install` is the whole setup, with the same SQL as production | Slower to start than SQLite, and only one process can use it |
| The model picks a lookup, code writes the answer | Numbers cannot be invented | Answers sound plainer, and questions outside the lookups are refused even if the data could answer them |
| Commentary in batches of a few balls | Fits free AI quotas | A line can appear several seconds after its ball. The ball's own facts are shown until then |
| Chat fails open when the model is down | Chat keeps working | Only the word list protects it during an outage |
| Six matches of ball history | The database stays small | `since=0` reaches back about an hour, not to the beginning |
| Tables created at startup | Nothing to run by hand | A later schema change needs a proper migration tool |

## What breaks first at 100,000 fans

In order:

1. **Fan-out on one process.** One Node process sends each ball in a loop. 100,000 sockets at about 800 bytes is 80 MB per ball, and the last fan in the loop waits longest. The fix is already in the design: more instances, each with its share of sockets, linked by Redis. Around 10,000 sockets each means about 10 instances, a planning figure to be confirmed with `npm run load` on the real hosts. Bandwidth comes next, so I would shorten the ball message (player ids instead of names) before adding machines.
2. **Chat.** Balls grow with fans, but chat grows with fans squared, since every message goes to everyone. At this size it needs rooms or sampling.
3. **Reconnect storms.** After a mobile network blip, thousands return together. Replays come from memory and delays are randomised, but loading the page fetches the match so far. That response is the same for everybody and should sit behind a CDN for a second or two.
4. **Predictions.** Most arrive in the seconds before an over. Each is one short transaction with a share lock, but 50,000 would exhaust the connection pool and could hold up the next ball. I would queue them in Redis with the lock time attached and write them in batches.
5. **The leaderboard** is summed from predictions after each over. A Redis sorted set would replace that.

Reading the score is not on the list. Hubs answer it from memory.
