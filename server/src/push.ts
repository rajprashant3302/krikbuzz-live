import * as webpush from 'web-push';
import type { Ball } from '../../shared/types.ts';
import { team } from '../../shared/teams.ts';
import { config } from './config.ts';
import { setting } from './db.ts';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';

// The server will POST to whatever endpoint a browser registers, so only real push services are allowed.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /^web\.push\.apple\.com$/, /\.push\.apple\.com$/];

export class Push {
  readonly publicKey: string;
  private db: Db;
  private constructor(db: Db, publicKey: string) {
    this.db = db;
    this.publicKey = publicKey;
  }
  static async create(db: Db) {
    const keys = JSON.parse(await setting(db, 'vapid', () => JSON.stringify(webpush.generateVAPIDKeys())));
    webpush.setVapidDetails(config.vapidContact, keys.publicKey, keys.privateKey);
    return new Push(db, keys.publicKey);
  }

  async subscribe(userId: number, sub: any) {
    let url: URL | null = null;
    try { url = new URL(sub?.endpoint); } catch { /* handled below */ }
    const { p256dh, auth } = sub?.keys ?? {};
    if (!url || url.protocol !== 'https:' || !PUSH_HOSTS.some((h) => h.test(url.hostname)) || typeof p256dh !== 'string' || typeof auth !== 'string') {
      throw new HttpError(400, 'bad_subscription', 'This browser sent a push address we cannot use.');
    }
    await this.db.query(
      `INSERT INTO push_subscriptions (endpoint, user_id, keys) VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, keys = EXCLUDED.keys`,
      [url.href, userId, JSON.stringify({ p256dh, auth })]);
  }
  async unsubscribe(userId: number, endpoint: unknown) {
    await this.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [String(endpoint), userId]);
  }

  async wicket(b: Ball) {
    const subs = await this.db.query('SELECT endpoint, keys FROM push_subscriptions');
    const body = JSON.stringify({
      title: `WICKET! ${b.wicket!.playerOut.name}`,
      body: `${team(b.battingTeam).name} ${b.score.runs}/${b.score.wickets} in ${b.score.overs}. Bowler: ${b.bowler.name}`,
    });
    for (let i = 0; i < subs.length; i += 50) {
      await Promise.all(subs.slice(i, i + 50).map((s) =>
        webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, body, { TTL: 60, urgency: 'high', timeout: 8000 }).catch((e) => {
          if (e.statusCode === 404 || e.statusCode === 410) return this.db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [s.endpoint]);
        })));
    }
  }
}
