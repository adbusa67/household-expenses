import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import handler from '../api/ledger.mjs';

test('authentication, origin and durable lockout',async()=>{
  const password = randomBytes(32).toString('hex');
  const dir=await mkdtemp(join(tmpdir(),'ledger-api-'));
  Object.assign(process.env,{TURSO_DATABASE_URL:`file:${join(dir,'db.sqlite')}`,TURSO_AUTH_TOKEN:'local',HOUSEHOLD_USER:'home',HOUSEHOLD_PASSWORD_SHA256:createHash('sha256').update(password).digest('hex'),APP_ORIGIN:'https://localhost'});
  const call=async(method,authorization,origin='https://localhost')=>{let status,body;const headers={};const res={setHeader(k,v){headers[k]=v},status(v){status=v;return this},json(v){body=v}};await handler({method,headers:{authorization,origin},body:{transactions:[]}},res);return {status,body,headers};};
  const basic=s=>`Basic ${Buffer.from(s).toString('base64')}`;
  try {
    assert.equal((await call('GET','')).status,401);
    assert.equal((await call('POST',basic('home:'+password),'https://evil.example')).status,403);
    assert.equal((await call('GET',basic('home:'+password))).status,200);
    for(let i=0;i<5;i++) assert.equal((await call('GET',basic('home:incorrect'))).status,401);
    assert.equal((await call('GET',basic('home:'+password))).status,429);
  } finally {await rm(dir,{recursive:true,force:true});}
});
