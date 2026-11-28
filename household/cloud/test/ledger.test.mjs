import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { init, importTransactions, readLedger, updateSplits, validate } from '../lib/ledger.mjs';

const row = (source_id,amount_cents=-20595) => ({account_id:'amex',source_id,date:'2026-01-03',payee:'Example retailer',amount_cents,splits:[{category:'Uncategorized',amount_cents}]});
test('atomic imports, duplicate identity, edits and transfer accounting', async () => {
  const dir=await mkdtemp(join(tmpdir(),'ledger-test-')); const db=createClient({url:`file:${join(dir,'db.sqlite')}`});
  try {
    await init(db);
    assert.deepEqual(await importTransactions(db,{transactions:[row('a'),row('b')]}),{added:2,skipped:0});
    const initial=await readLedger(db);
    await updateSplits(db,{id:initial.transactions.find(x=>x.id===1).id,splits:[{transfer_account_id:'vanilla',amount_cents:-20000},{category:'Card Fees',amount_cents:-595}]});
    assert.deepEqual(await importTransactions(db,{transactions:[row('a'),row('c')]}),{added:1,skipped:1});
    const view=await readLedger(db);
    assert.equal(view.accounts.find(a=>a.id==='vanilla').balance_cents,20000);
    assert.equal(view.accounts.find(a=>a.id==='amex').balance_cents,-61785);
    assert.equal(view.monthly_totals[0].spending_cents,41785);
    await assert.rejects(importTransactions(db,{transactions:[row('d'),row('a',-100)]}),/conflicts/);
    assert.equal((await readLedger(db)).transactions.length,3);
    await assert.rejects(importTransactions(db,{transactions:[row('e'),{...row('f'),splits:[{category:'bad',amount_cents:-1}]}]}),/sum/);
    assert.equal((await readLedger(db)).transactions.length,3);
  } finally { db.close(); await rm(dir,{recursive:true,force:true}); }
});
test('date and split validation',()=>{
  assert.throws(()=>validate({transactions:[{...row('x'),date:'2026-02-30'}]}),/Invalid/);
  assert.throws(()=>validate({transactions:[{...row('x'),splits:[{transfer_account_id:'amex',amount_cents:-20595}]}]}),/Invalid/);
});
test('history is bounded while balances cover all records',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'ledger-test-')); const db=createClient({url:`file:${join(dir,'db.sqlite')}`});
  try { await init(db); await importTransactions(db,{transactions:Array.from({length:200},(_,i)=>row(`r${i}`,-1))}); await importTransactions(db,{transactions:[row('last',-1)]}); const v=await readLedger(db); assert.equal(v.transactions.length,200); assert.equal(v.accounts.find(a=>a.id==='amex').balance_cents,-201); }
  finally {db.close();await rm(dir,{recursive:true,force:true});}
});
test('overlapping concurrent imports never duplicate or partially commit',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'ledger-test-')); const url=`file:${join(dir,'db.sqlite')}`;
  const a=createClient({url}), b=createClient({url});
  try {
    await init(a);
    const batches=[{transactions:[row('shared'),row('left')]},{transactions:[row('shared'),row('right')]}];
    const results=await Promise.allSettled([importTransactions(a,batches[0]),importTransactions(b,batches[1])]);
    a.close(); b.close();
    const verify=createClient({url});
    for (let i=0;i<results.length;i++) if(results[i].status==='rejected') await importTransactions(verify,batches[i]);
    const v=await readLedger(verify);
    verify.close();
    assert.equal(v.transactions.length,3);
    assert.equal(v.accounts.find(x=>x.id==='amex').balance_cents,-61785);
  } finally {a.close();b.close();await rm(dir,{recursive:true,force:true});}
});
