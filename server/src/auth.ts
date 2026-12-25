import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { User } from '../../shared/types.ts';
import type { Config } from './config.ts';
import { setting } from './db.ts';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('base64url')}.${(await scrypt(password, salt, 32)).toString('base64url')}`;
}
export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split('.');
  return timingSafeEqual(await scrypt(password, Buffer.from(salt!, 'base64url'), 32), Buffer.from(hash!, 'base64url'));
}

const publicUser = (r: Record<string, any>): User => ({ id: r.id, email: r.email, name: r.name, role: r.role });

function credentials(body: any) {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  return { email, password };
}

declare global {
  namespace Express { interface Request { user?: User } }
}

export class Auth {
  private db: Db;
  private secret: string;
  private decoy: string;
  private constructor(db: Db, secret: string, decoy: string) {
    this.db = db;
    this.secret = secret;
    this.decoy = decoy;
  }

  static async create(db: Db, cfg: Config) {
    const secret = cfg.jwtSecret ?? (await setting(db, 'jwt_secret', () => randomBytes(48).toString('base64url')));
    const auth = new Auth(db, secret, await hashPassword(randomBytes(12).toString('hex')));
    if (cfg.adminEmail && cfg.adminPassword) {
      await db.query(
        `INSERT INTO users (email, name, password_hash, role) VALUES ($1, 'Match admin', $2, 'admin')
         ON CONFLICT (email) DO UPDATE SET role = 'admin', password_hash = EXCLUDED.password_hash`,
        [cfg.adminEmail, await hashPassword(cfg.adminPassword)]);
    }
    if (cfg.testFanEmail && cfg.testFanPassword) {
      // Never touches an admin, so a mix-up in the settings cannot publish an admin password.
      await db.query(
        `INSERT INTO users (email, name, password_hash) VALUES ($1, 'Test fan', $2)
         ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash WHERE users.role = 'fan'`,
        [cfg.testFanEmail, await hashPassword(cfg.testFanPassword)]);
    }
    return auth;
  }

  private session(user: User) {
    return { token: jwt.sign({}, this.secret, { subject: String(user.id), expiresIn: '7d', algorithm: 'HS256' }), user };
  }

  async signup(body: any) {
    const { email, password } = credentials(body);
    const name = typeof body?.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new HttpError(400, 'bad_email', 'Enter a valid email address.');
    if (password.length < 6 || password.length > 200) throw new HttpError(400, 'bad_password', 'Use a password of at least 6 characters.');
    if (name.length < 1 || name.length > 40) throw new HttpError(400, 'bad_name', 'Enter a name of up to 40 characters.');
    // Everyone who signs up is a fan. A role in the request body is ignored.
    const rows = await this.db.query(
      'INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING *',
      [email, name, await hashPassword(password)]);
    if (!rows[0]) throw new HttpError(409, 'email_taken', 'That email already has an account. Log in instead.');
    return this.session(publicUser(rows[0]));
  }

  async login(body: any) {
    const { email, password } = credentials(body);
    const [row] = await this.db.query('SELECT * FROM users WHERE email = $1', [email]);
    // Hash either way, so response time does not reveal which emails exist.
    const ok = await checkPassword(password.slice(0, 200), row?.password_hash ?? this.decoy);
    if (!row || !ok) throw new HttpError(401, 'bad_login', 'Wrong email or password.');
    return this.session(publicUser(row));
  }

  /** Attaches the user if a token is sent. The role is read from the database, never from the token. */
  identify = async (req: Request, _res: Response, next: NextFunction) => {
    const token = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return next();
    let id: number;
    try {
      id = Number(jwt.verify(token, this.secret, { algorithms: ['HS256'] }).sub);
    } catch {
      throw new HttpError(401, 'bad_token', 'Your session has ended. Log in again.');
    }
    const [row] = await this.db.query('SELECT id, email, name, role FROM users WHERE id = $1', [id]);
    if (!row) throw new HttpError(401, 'bad_token', 'Your session has ended. Log in again.');
    req.user = publicUser(row);
    next();
  };
}

export function requireUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) throw new HttpError(401, 'login_required', 'Log in to do that.');
  next();
}
export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) throw new HttpError(401, 'login_required', 'Log in to do that.');
  if (req.user.role !== 'admin') throw new HttpError(403, 'admin_only', 'Only an admin can do that.');
  next();
}
