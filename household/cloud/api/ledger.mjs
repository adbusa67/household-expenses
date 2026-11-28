import { aiConfigured, classifyMerchants } from '../lib/classify.mjs';
import { createClient } from '@libsql/client';
import { createHash, timingSafeEqual } from 'node:crypto';
import { init, importTransactions, readLedger, updateSplits } from '../lib/ledger.mjs';

const digest = s => createHash('sha256').update(s).digest();
const same = (a,b) => timingSafeEqual(digest(a), digest(b));
let initialized;
function reply(res,status,body) { res.setHeader('Cache-Control','no-store'); res.status(status).json(body); }
export default async function handler(req,res) {
  const {TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, HOUSEHOLD_USER, HOUSEHOLD_PASSWORD_SHA256, APP_ORIGIN, VERCEL, VERCEL_URL, VERCEL_BRANCH_URL} = process.env;
  const origins = [APP_ORIGIN, ...(VERCEL === '1' ? [VERCEL_URL, VERCEL_BRANCH_URL].filter(host => typeof host === 'string' && /^[a-z0-9.-]+$/i.test(host)).map(host => `https://${host}`) : [])].filter(Boolean);
  if (!TURSO_DATABASE_URL || !TURSO_AUTH_TOKEN || !HOUSEHOLD_USER || HOUSEHOLD_USER.includes(':') || !/^[a-f0-9]{64}$/i.test(HOUSEHOLD_PASSWORD_SHA256 || '') || origins.length === 0 || origins.some(origin => { try { const u = new URL(origin); return u.protocol !== 'https:' || u.origin !== origin; } catch { return true; } })) return reply(res,503,{error:'Service unavailable'});
  if (!['GET','POST','PATCH'].includes(req.method)) { res.setHeader('Allow','GET, POST, PATCH'); return reply(res,405,{error:'Method not allowed'}); }
  if (req.method !== 'GET' && !origins.includes(req.headers.origin)) return reply(res,403,{error:'Invalid origin'});
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) { res.setHeader('WWW-Authenticate','Basic realm=\"Household\", charset=\"UTF-8\"'); return reply(res,401,{error:'Authentication required'}); }
  let db;
  try {
    db = createClient({url:TURSO_DATABASE_URL,authToken:TURSO_AUTH_TOKEN});
    if (!initialized) initialized = init(db).catch(error => { initialized = undefined; throw error; });
    await initialized;
    let supplied = '';
    if (header.startsWith('Basic ')) supplied = Buffer.from(header.slice(6),'base64').toString('utf8');
    const separator = supplied.indexOf(':');
    const username = separator < 0 ? '' : supplied.slice(0, separator);
    const password = separator < 0 ? '' : supplied.slice(separator + 1);
    const valid = same(username, HOUSEHOLD_USER) && timingSafeEqual(digest(password), Buffer.from(HOUSEHOLD_PASSWORD_SHA256, 'hex'));
    const now = Date.now();
    const transaction = await db.transaction('write');
    let blocked;
    try {
      await transaction.execute({sql:'INSERT INTO auth_throttle(id,window_start,failures) VALUES(1,?,0) ON CONFLICT(id) DO UPDATE SET window_start=CASE WHEN window_start<=? THEN excluded.window_start ELSE window_start END, failures=CASE WHEN window_start<=? THEN 0 ELSE failures END',args:[now,now-900000,now-900000]});
      const result = await transaction.execute('SELECT failures FROM auth_throttle WHERE id=1');
      blocked = Number(result.rows[0].failures) >= 5;
      if (!valid && !blocked) await transaction.execute('UPDATE auth_throttle SET failures=failures+1 WHERE id=1');
      await transaction.commit();
    } catch (e) { await transaction.rollback(); throw e; } finally { transaction.close(); }
    if (blocked) { res.setHeader('Retry-After','900'); return reply(res,429,{error:'Try again later'}); }
    if (!valid) { res.setHeader('WWW-Authenticate','Basic realm="Household", charset="UTF-8"'); return reply(res,401,{error:'Authentication required'}); }
    if (req.method === 'GET') {
      const month = new URL(req.url || '/', 'https://localhost').searchParams.get('month');
      if (month !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return reply(res,400,{error:'Invalid month'});
      return reply(res,200,{...await readLedger(db, month), ai_configured: aiConfigured()});
    }
    if (req.method === 'POST' && req.body?.classification !== undefined) {
      if (!aiConfigured()) return reply(res,503,{error:'AI categorization is not configured'});
      try { return reply(res,200,{categories:await classifyMerchants(req.body.classification)}); }
      catch { return reply(res,422,{error:'AI could not categorize these merchants'}); }
    }
    try { return reply(res,200,await (req.method === 'PATCH' ? updateSplits(db,req.body) : importTransactions(db,req.body))); }
    catch (e) { if (/^(Invalid|Splits must|Source ID conflicts|Transaction limit)/.test(e.message)) return reply(res,400,{error:e.message}); throw e; }
  } catch { return reply(res,503,{error:'Service unavailable'}); }
  finally { db?.close(); }
}
