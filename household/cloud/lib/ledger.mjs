export const accounts = Object.freeze([
  ['td-chequing', 'TD Chequing'], ['scotia-chequing', 'Spouse Scotiabank Chequing'],
  ['amex', 'Amex'], ['td-credit', 'TD Credit Card'],
  ['scotia-credit', 'Scotiabank Credit Card'], ['vanilla', 'Vanilla Prepaid'],
]);
const ids = new Set(accounts.map(([id]) => id));
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const cents = value => Number.isSafeInteger(value) && Math.abs(value) <= 1000000000;
export function validate(body) {
  if (!body || !Array.isArray(body.transactions) || body.transactions.length < 1 || body.transactions.length > 200) throw Error('Invalid transactions');
  return body.transactions.map(t => {
    if (!t || !ids.has(t.account_id) || !text(t.source_id, 160) || !text(t.payee, 200) || !/^\d{4}-\d{2}-\d{2}$/.test(t.date) || Number.isNaN(Date.parse(`${t.date}T00:00:00Z`)) || new Date(`${t.date}T00:00:00Z`).toISOString().slice(0, 10) !== t.date || !cents(t.amount_cents) || !Array.isArray(t.splits) || !t.splits.length || t.splits.length > 20) throw Error('Invalid transaction');
    const splits = t.splits.map(s => {
      if (!s || !cents(s.amount_cents) || s.amount_cents === 0 || (s.transfer_account_id != null && (!ids.has(s.transfer_account_id) || s.transfer_account_id === t.account_id)) || (s.transfer_account_id == null && !text(s.category, 100))) throw Error('Invalid split');
      return {category:s.transfer_account_id == null ? s.category.trim() : null, amount_cents:s.amount_cents, transfer_account_id:s.transfer_account_id ?? null};
    });
    if (splits.reduce((sum, s) => sum + s.amount_cents, 0) !== t.amount_cents) throw Error('Splits must sum to amount');
    return {account_id:t.account_id, source_id:t.source_id.trim(), date:t.date, payee:t.payee.trim(), amount_cents:t.amount_cents, splits};
  });
}
export async function init(db) {
  await db.batch([
    'CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS transactions (id INTEGER PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), source_id TEXT NOT NULL, date TEXT NOT NULL, payee TEXT NOT NULL, amount_cents INTEGER NOT NULL, UNIQUE(account_id, source_id))',
    'CREATE TABLE IF NOT EXISTS splits (transaction_id INTEGER NOT NULL REFERENCES transactions(id), position INTEGER NOT NULL, category TEXT, amount_cents INTEGER NOT NULL, transfer_account_id TEXT REFERENCES accounts(id), PRIMARY KEY(transaction_id, position))',
    'CREATE INDEX IF NOT EXISTS transactions_account ON transactions(account_id)',
    'CREATE INDEX IF NOT EXISTS splits_transfer ON splits(transfer_account_id)',
    'CREATE TABLE IF NOT EXISTS auth_throttle (id INTEGER PRIMARY KEY CHECK(id=1), window_start INTEGER NOT NULL, failures INTEGER NOT NULL)',
    ...accounts.map(([id,name]) => ({sql:'INSERT OR IGNORE INTO accounts(id,name) VALUES(?,?)',args:[id,name]})),
  ], 'write');
}
export async function importTransactions(db, input) {
  const rows = validate(input), tx = await db.transaction('write');
  try {
    const tuples = rows.map(() => '(?,?)').join(',');
    const existing = await tx.execute({sql:`SELECT id,account_id,source_id,date,payee,amount_cents FROM transactions WHERE (account_id,source_id) IN (VALUES ${tuples})`,args:rows.flatMap(r => [r.account_id,r.source_id])});
    // Categories and splits are editable; identity is the immutable source row.
    const known = new Map(existing.rows.map(e => [`${e.account_id}\0${e.source_id}`, {account_id:e.account_id,source_id:e.source_id,date:e.date,payee:e.payee,amount_cents:Number(e.amount_cents)}]));
    const fresh = [];
    for (const row of rows) {
      const key = `${row.account_id}\0${row.source_id}`, old = known.get(key);
      const identity = {account_id:row.account_id,source_id:row.source_id,date:row.date,payee:row.payee,amount_cents:row.amount_cents};
      if (old && JSON.stringify(old) !== JSON.stringify(identity)) throw Error('Source ID conflicts with an existing transaction');
      if (!old) { known.set(key,identity); fresh.push(row); }
    }
    const count = await tx.execute('SELECT COUNT(*) AS n FROM transactions');
    if (Number(count.rows[0].n) + fresh.length > 100000) throw Error('Transaction limit reached');
    if (fresh.length) {
      await tx.execute({sql:`INSERT INTO transactions(account_id,source_id,date,payee,amount_cents) VALUES ${fresh.map(() => '(?,?,?,?,?)').join(',')}`,args:fresh.flatMap(r => [r.account_id,r.source_id,r.date,r.payee,r.amount_cents])});
      const children = fresh.flatMap(r => r.splits.map((s,i) => [r.account_id,r.source_id,i,s.category,s.amount_cents,s.transfer_account_id]));
      await tx.execute({sql:`INSERT INTO splits(transaction_id,position,category,amount_cents,transfer_account_id) VALUES ${children.map(() => '((SELECT id FROM transactions WHERE account_id=? AND source_id=?),?,?,?,?)').join(',')}`,args:children.flat()});
    }
    await tx.commit();
    return {added:fresh.length,skipped:rows.length-fresh.length};
  } catch (e) { await tx.rollback(); throw e; } finally { tx.close(); }
}
export async function updateSplits(db, body) {
  if (!body || !Number.isSafeInteger(body.id) || body.id < 1 || !Array.isArray(body.splits)) throw Error('Invalid update');
  const tx = await db.transaction('write');
  try {
    const result = await tx.execute({sql:'SELECT account_id,source_id,date,payee,amount_cents FROM transactions WHERE id=?',args:[body.id]});
    if (!result.rows.length) throw Error('Invalid transaction');
    const row = result.rows[0];
    const [value] = validate({transactions:[{...row,amount_cents:Number(row.amount_cents),splits:body.splits}]});
    await tx.execute({sql:'DELETE FROM splits WHERE transaction_id=?',args:[body.id]});
    await tx.execute({sql:`INSERT INTO splits(transaction_id,position,category,amount_cents,transfer_account_id) VALUES ${value.splits.map(() => '(?,?,?,?,?)').join(',')}`,args:value.splits.flatMap((s,i) => [body.id,i,s.category,s.amount_cents,s.transfer_account_id])});
    await tx.commit();
    return {updated:true};
  } catch (e) { await tx.rollback(); throw e; } finally { tx.close(); }
}
export async function readLedger(db, month = null) {
  const recent = "SELECT id FROM transactions WHERE (? IS NULL OR substr(date,1,7)=?) ORDER BY date DESC,id DESC LIMIT 200";
  const args = [month, month];
  const [a,t,s,totals,categories] = await db.batch([
    `SELECT a.id,a.name, COALESCE((SELECT SUM(amount_cents) FROM transactions WHERE account_id=a.id),0)-COALESCE((SELECT SUM(amount_cents) FROM splits WHERE transfer_account_id=a.id),0) AS balance_cents FROM accounts a ORDER BY a.rowid`,
    {sql: `SELECT id,account_id,date,payee,amount_cents FROM transactions WHERE id IN (${recent}) ORDER BY date DESC,id DESC`, args},
    {sql: `SELECT transaction_id,category,amount_cents,transfer_account_id FROM splits WHERE transaction_id IN (${recent}) ORDER BY transaction_id,position`, args},
    `SELECT substr(t.date,1,7) AS month, SUM(CASE WHEN s.transfer_account_id IS NULL AND s.category <> 'Opening Balance' AND s.amount_cents<0 THEN -s.amount_cents ELSE 0 END) AS spending_cents, SUM(CASE WHEN s.transfer_account_id IS NULL AND s.category <> 'Opening Balance' AND s.amount_cents>0 THEN s.amount_cents ELSE 0 END) AS income_cents FROM splits s JOIN transactions t ON t.id=s.transaction_id GROUP BY substr(t.date,1,7) ORDER BY month DESC LIMIT 120`,
    `SELECT substr(t.date,1,7) AS month, s.category, SUM(-s.amount_cents) AS spending_cents
      FROM splits s JOIN transactions t ON t.id=s.transaction_id
      WHERE s.transfer_account_id IS NULL AND s.category NOT IN ('Opening Balance','Income','Credit Card Payment')
      GROUP BY month,s.category HAVING SUM(-s.amount_cents)>0 ORDER BY month DESC`,
  ], 'read');
  const grouped = new Map(); for (const x of s.rows) { const key=String(x.transaction_id); if(!grouped.has(key)) grouped.set(key,[]); grouped.get(key).push({category:x.category,amount_cents:Number(x.amount_cents),transfer_account_id:x.transfer_account_id}); }
  return {accounts:a.rows.map(row => ({...row,balance_cents:Number(row.balance_cents)})),transactions:t.rows.map(row => ({...row,id:Number(row.id),amount_cents:Number(row.amount_cents),splits:grouped.get(String(row.id)) || []})),category_totals:categories.rows.map(row => ({...row,spending_cents:Number(row.spending_cents)})),monthly_totals:totals.rows.map(row => ({...row,spending_cents:Number(row.spending_cents),income_cents:Number(row.income_cents)}))};
}
