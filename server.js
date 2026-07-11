'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {promisify} = require('util');
const {DatabaseSync} = require('node:sqlite');

const scrypt = promisify(crypto.scrypt);
const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const DATABASE_FILE = path.join(DATA_DIR, 'app.sqlite');
const ALLOWED_HOST = 'dalel-manhin.com';
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
const TYPES = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.txt':'text/plain; charset=utf-8'};

fs.mkdirSync(DATA_DIR, {recursive:true});
const db = new DatabaseSync(DATABASE_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ai_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    encrypted_api_key TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT 'gpt-5.4-mini',
    updated_at TEXT NOT NULL
  );
`);

function send(response, status, body, type = 'text/plain; charset=utf-8', headers = {}){
  response.writeHead(status, {'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers});
  response.end(body);
}
function json(response, status, payload, headers = {}){ send(response, status, JSON.stringify(payload), 'application/json; charset=utf-8', headers); }

async function readJson(request, limit = 1024 * 1024){
  let body = '';
  for await (const chunk of request){ body += chunk; if(Buffer.byteLength(body) > limit) throw new Error('REQUEST_TOO_LARGE'); }
  try { return JSON.parse(body || '{}'); } catch { throw new Error('INVALID_JSON'); }
}

function cookies(request){
  return Object.fromEntries(String(request.headers.cookie || '').split(';').map(item => item.trim().split('=').map(decodeURIComponent)).filter(item => item.length === 2));
}
function tokenHash(token){ return crypto.createHash('sha256').update(String(token || '')).digest('hex'); }
function publicUser(user){ return {id:user.id,name:user.name,email:user.email}; }

function currentUser(request){
  const token = cookies(request).session;
  if(!token) return null;
  const user = db.prepare(`SELECT users.id, users.name, users.email FROM sessions JOIN users ON users.id = sessions.user_id WHERE sessions.token_hash = ? AND sessions.expires_at > ?`).get(tokenHash(token), Date.now());
  if(!user) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
  return user || null;
}

function createSession(user){
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)').run(tokenHash(token), user.id, Date.now() + SESSION_TTL);
  return token;
}

async function hashPassword(password){
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${Buffer.from(await scrypt(password, salt, 64)).toString('hex')}`;
}
async function verifyPassword(password, stored){
  const [salt, expectedHex] = String(stored).split(':');
  if(!salt || !expectedHex) return false;
  const actual = Buffer.from(await scrypt(password, salt, 64));
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function encryptionKey(){ return process.env.APP_SECRET ? crypto.createHash('sha256').update(process.env.APP_SECRET).digest() : null; }
function encryptSecret(value){
  const key = encryptionKey();
  if(!key) throw new Error('APP_SECRET_REQUIRED');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${encrypted.toString('base64')}`;
}
function decryptSecret(value){
  const key = encryptionKey();
  if(!key) throw new Error('APP_SECRET_REQUIRED');
  const [iv, tag, encrypted] = String(value).split('.').map(part => Buffer.from(part, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

async function authRoute(request, requestUrl, response){
  if(requestUrl.pathname === '/api/auth/me' && request.method === 'GET'){
    const user = currentUser(request);
    return json(response, 200, {user:user ? publicUser(user) : null,guest:!user});
  }
  if(requestUrl.pathname === '/api/auth/register' && request.method === 'POST'){
    const input = await readJson(request);
    const name = String(input.name || '').trim();
    const email = String(input.email || '').trim().toLowerCase();
    const password = String(input.password || '');
    if(name.length < 2) return json(response, 422, {error:'Enter your full name.'});
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(response, 422, {error:'Enter a valid email address.'});
    if(password.length < 8) return json(response, 422, {error:'Password must contain at least 8 characters.'});
    if(db.prepare('SELECT id FROM users WHERE email = ?').get(email)) return json(response, 409, {error:'An account with this email already exists.'});
    const user = {id:crypto.randomUUID(),name,email,created_at:new Date().toISOString()};
    db.prepare('INSERT INTO users (id,name,email,password_hash,created_at) VALUES (?,?,?,?,?)').run(user.id,user.name,user.email,await hashPassword(password),user.created_at);
    const token = createSession(user);
    return json(response, 201, {user:publicUser(user)}, {'Set-Cookie':`session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL / 1000}`});
  }
  if(requestUrl.pathname === '/api/auth/login' && request.method === 'POST'){
    const input = await readJson(request);
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(input.email || '').trim().toLowerCase());
    if(!user || !(await verifyPassword(String(input.password || ''), user.password_hash))) return json(response, 401, {error:'Invalid email address or password.'});
    const token = createSession(user);
    return json(response, 200, {user:publicUser(user)}, {'Set-Cookie':`session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL / 1000}`});
  }
  if(requestUrl.pathname === '/api/auth/logout' && request.method === 'POST'){
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(cookies(request).session));
    return json(response, 200, {ok:true}, {'Set-Cookie':'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});
  }
  return false;
}

async function aiSettings(request, response, user){
  if(request.method === 'GET'){
    const setting = db.prepare('SELECT model, updated_at FROM ai_settings WHERE user_id = ?').get(user.id);
    return json(response, 200, {configured:!!setting,model:setting?.model || 'gpt-5.4-mini',updatedAt:setting?.updated_at || null,appSecretConfigured:!!encryptionKey()});
  }
  if(request.method === 'PUT'){
    if(!encryptionKey()) return json(response, 503, {error:'APP_SECRET must be configured before saving a personal API key.'});
    const input = await readJson(request);
    const apiKey = String(input.apiKey || '').trim();
    const model = String(input.model || 'gpt-5.4-mini').trim();
    if(!apiKey.startsWith('sk-') || apiKey.length < 20) return json(response, 422, {error:'Enter a valid OpenAI API key.'});
    if(!/^[a-zA-Z0-9._-]+$/.test(model)) return json(response, 422, {error:'Enter a valid model ID.'});
    db.prepare(`INSERT INTO ai_settings (user_id,encrypted_api_key,model,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET encrypted_api_key=excluded.encrypted_api_key,model=excluded.model,updated_at=excluded.updated_at`).run(user.id,encryptSecret(apiKey),model,new Date().toISOString());
    return json(response, 200, {configured:true,model});
  }
  if(request.method === 'DELETE'){
    db.prepare('DELETE FROM ai_settings WHERE user_id = ?').run(user.id);
    return json(response, 200, {configured:false});
  }
  return json(response, 405, {error:'Method not allowed.'});
}

async function fetchRemote(requestUrl, response){
  let target;
  try { target = new URL(requestUrl.searchParams.get('url')); } catch { return send(response, 400, 'Invalid URL'); }
  if(target.protocol !== 'https:' || ![ALLOWED_HOST,`www.${ALLOWED_HOST}`].includes(target.hostname) || !/^\/organisations\/[^/]+\/details\/?$/.test(target.pathname)) return send(response, 403, 'Only Dalel Manhin detail URLs are allowed');
  try {
    const remote = await fetch(target,{headers:{'User-Agent':'Mozilla/5.0','Accept':'text/html'}});
    send(response,remote.status,await remote.text(),'text/html; charset=utf-8');
  } catch(error){ send(response,502,'Remote request failed: '+error.message); }
}

function extractResponseText(payload){ return (payload.output || []).flatMap(item => item.content || []).filter(item => item.type === 'output_text').map(item => item.text).join('\n').trim(); }

async function aiChat(request,response,user){
  let apiKey = process.env.OPENAI_API_KEY || '';
  let model = process.env.OPENAI_MODEL || 'gpt-5.4-mini';
  if(user){
    const setting = db.prepare('SELECT encrypted_api_key, model FROM ai_settings WHERE user_id = ?').get(user.id);
    if(setting){
      try { apiKey = decryptSecret(setting.encrypted_api_key); model = setting.model; }
      catch { return json(response,503,{error:'Your AI key cannot be decrypted. Confirm that APP_SECRET has not changed.'}); }
    }
  }
  if(!apiKey) return json(response,user ? 409 : 401,{error:user ? 'Save your OpenAI API key in AI Settings first.' : 'Sign in and configure your AI key to use AI chat.'});
  const input = await readJson(request,2*1024*1024);
  const messages = Array.isArray(input.messages) ? input.messages.slice(-12) : [];
  const fields = Array.isArray(input.fields) ? input.fields.slice(0,50) : [];
  const rows = Array.isArray(input.rows) ? input.rows.slice(0,100) : [];
  const system = `You are the data assistant for an organisation scraper. Reply helpfully and optionally propose safe table edits. Return ONLY valid JSON: {"reply":"text","actions":[{"type":"add_field","label":"exact details-page label"},{"type":"update_row","profile_url":"URL or empty","company_name":"name or empty","updates":{"field_key":"new value"}},{"type":"delete_field","field":"custom field key"}]}. Never invent profile URLs. Only use supplied field keys for row updates. Use actions only when explicitly asked to modify data. Fields: ${JSON.stringify(fields)}. Rows: ${JSON.stringify(rows)}.`;
  const apiResponse = await fetch('https://api.openai.com/v1/responses',{method:'POST',headers:{'Authorization':`Bearer ${apiKey}`,'Content-Type':'application/json'},body:JSON.stringify({model,instructions:system,input:messages.map(message=>({role:message.role==='assistant'?'assistant':'user',content:String(message.content||'')})),max_output_tokens:1200})});
  const payload = await apiResponse.json();
  if(!apiResponse.ok) return json(response,apiResponse.status,{error:payload.error?.message||'OpenAI request failed.'});
  const text = extractResponseText(payload).replace(/^```(?:json)?\s*|\s*```$/g,'');
  try { const result=JSON.parse(text); return json(response,200,{reply:String(result.reply||''),actions:Array.isArray(result.actions)?result.actions:[]}); }
  catch { return json(response,200,{reply:text||'The AI returned an empty response.',actions:[]}); }
}

function serveFile(urlPath,response){
  const relative=urlPath==='/'?'index.html':decodeURIComponent(urlPath.slice(1));
  const filePath=path.resolve(ROOT,relative); const relativePath=path.relative(ROOT,filePath);
  if(relativePath.startsWith('..')||relativePath==='data'||relativePath.startsWith(`data${path.sep}`)||relativePath.split(path.sep).some(part=>part.startsWith('.'))||!fs.existsSync(filePath)||fs.statSync(filePath).isDirectory()) return send(response,404,'Not found');
  send(response,200,fs.readFileSync(filePath),TYPES[path.extname(filePath)]||'application/octet-stream');
}

http.createServer(async(request,response)=>{
  try{
    const requestUrl=new URL(request.url,`http://${request.headers.host}`);
    if(requestUrl.pathname.startsWith('/api/auth/')){ const handled=await authRoute(request,requestUrl,response); if(handled!==false)return; }
    const user=currentUser(request);
    if(requestUrl.pathname==='/api/detail-html'&&request.method==='GET') return fetchRemote(requestUrl,response);
    if(requestUrl.pathname==='/api/ai/chat'&&request.method==='POST') return aiChat(request,response,user);
    if(requestUrl.pathname==='/api/ai/settings'){
      if(!user) return json(response,401,{error:'Sign in to manage personal AI settings.'});
      return aiSettings(request,response,user);
    }
    if(requestUrl.pathname.startsWith('/api/')) return json(response,404,{error:'API route not found.'});
    serveFile(requestUrl.pathname,response);
  }catch(error){
    const status=error.message==='REQUEST_TOO_LARGE'?413:error.message==='INVALID_JSON'?400:500;
    json(response,status,{error:status===500?'Unexpected server error.':error.message});
  }
}).listen(PORT,()=>console.log(`Open http://localhost:${PORT}`));
