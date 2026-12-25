# How it works

```
             ┌────────── lease on the match row ──────────┐
simulator → engine ── one statement ────→ Postgres        │ only one instance bowls
               │      ball + seq, match position,         │
               │      points for the finished over        │
               └─→ bus (local, and Redis if present) ─→ hub on every instance ─→ sockets
                     └─→ afterwards: commentary, summary, push
```

**One reducer.** `shared/scorecard.ts` folds balls into a scorecard. The server uses it to decide what to bowl next and to answer questions, the browser uses it to draw the screen, and the tests check it against an independent recount over 60 matches. There is no second place where a score is worked out.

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

## What breaks first at 100,000 fans

In order:

1. **Fan-out on one process.** One Node process sends each ball in a loop. 100,000 sockets at about 800 bytes is 80 MB per ball, and the last fan in the loop waits longest. The fix is already in the design: more instances, each with its share of sockets, linked by Redis. Around 10,000 sockets each means about 10 instances, a planning figure to be confirmed with `npm run load` on the real hosts. Bandwidth comes next, so I would shorten the ball message (player ids instead of names) before adding machines.
2. **Chat.** Balls grow with fans, but chat grows with fans squared, since every message goes to everyone. At this size it needs rooms or sampling.
3. **Reconnect storms.** After a mobile network blip, thousands return together. Replays come from memory and delays are randomised, but loading the page fetches the match so far. That response is the same for everybody and should sit behind a CDN for a second or two.
4. **Predictions.** Most arrive in the seconds before an over. Each is one short transaction with a share lock, but 50,000 would exhaust the connection pool and could hold up the next ball. I would queue them in Redis with the lock time attached and write them in batches.
5. **The leaderboard** is summed from predictions after each over. A Redis sorted set would replace that.

Reading the score is not on the list. Hubs answer it from memory.
