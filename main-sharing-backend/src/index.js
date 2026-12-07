const ALLOWED_ORIGIN = 'https://rorymallard78-design.github.io';
const MAX_BODY = 8_000_000;
const MAX_CARDS = 250;
const CHUNK_SIZE = 100_000;
const LIFETIME = 30 * 24 * 60 * 60;
const FIELDS = ['id','player','sport','year','team','set','cardNum','variation','printRun','condition','grade','certNumber','value','photo'];

function response(body, status = 200, origin = '') {
  const headers = {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Vary':'Origin'};
  if (origin === ALLOWED_ORIGIN) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
    headers['Access-Control-Max-Age'] = '3600';
  }
  return new Response(JSON.stringify(body), {status, headers});
}
const problem = (message, status, origin) => response({ok:false,error:message}, status, origin);

function cleanCards(cards) {
  if (!Array.isArray(cards) || cards.length > MAX_CARDS) throw Error('Only collections of up to 250 cards can be shared');
  return cards.map(card => {
    if (!card || typeof card !== 'object' || Array.isArray(card)) throw Error('Invalid card data');
    const clean = {};
    for (const field of FIELDS) {
      const value = card[field];
      if (field === 'photo') {
        if (value == null || value === '') continue;
        if (typeof value !== 'string' || value.length > 90_000 || !/^data:image\/(?:jpeg|png|webp);base64,[\w+/]+=*$/.test(value)) throw Error('One card photo is too large or invalid');
        clean.photo = value;
      } else if (field === 'id') clean.id = Number.isSafeInteger(Number(value)) ? Number(value) : 0;
      else if (field === 'value') {
        if (Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 100_000_000) clean.value = Number(value);
      } else clean[field] = typeof value === 'string' ? value.slice(0, 180) : '';
    }
    return clean;
  });
}

async function publish(request, env, origin) {
  if (origin !== ALLOWED_ORIGIN) return problem('This sharing service is available only from CardVault', 403, origin);
  try {
    if (Number(request.headers.get('Content-Length') || 0) > MAX_BODY) throw Error('Collection exceeds the 8 MB sharing limit');
    const raw = await request.text();
    if (raw.length > MAX_BODY) throw Error('Collection exceeds the 8 MB sharing limit');
    const cards = cleanCards(JSON.parse(raw).cards);
    const contents = JSON.stringify(cards);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
    const ipHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
    const recent = await env.DB.prepare('SELECT COUNT(*) n FROM shares WHERE ip_hash=? AND created_at > unixepoch()-3600').bind(ipHash).first();
    if (Number(recent?.n || 0) >= 10) return problem('Sharing limit reached. Try again later.', 429, origin);
    const id = crypto.randomUUID().replace(/-/g,'');
    const chunks = [];
    for (let i=0; i<contents.length; i+=CHUNK_SIZE) chunks.push(contents.slice(i,i+CHUNK_SIZE));
    await env.DB.batch([
      env.DB.prepare('INSERT INTO shares(id,ip_hash,created_at,expires_at,chunk_count,card_count) VALUES(?,?,unixepoch(),unixepoch()+?,?,?)').bind(id,ipHash,LIFETIME,chunks.length,cards.length),
      ...chunks.map((chunk, seq) => env.DB.prepare('INSERT INTO share_chunks(share_id,seq,contents) VALUES(?,?,?)').bind(id,seq,chunk))
    ]);
    return response({ok:true,id,cards:cards.length,expiresInDays:30}, 201, origin);
  } catch (error) { return problem(error.message || 'Invalid collection', 400, origin); }
}

async function readShare(id, env, origin) {
  if (!/^[a-f0-9]{32}$/.test(id)) return problem('Invalid collection link', 400, origin);
  const meta = await env.DB.prepare('SELECT card_count FROM shares WHERE id=? AND expires_at>unixepoch()').bind(id).first();
  if (!meta) return problem('This collection link is unavailable or expired', 404, origin);
  const rows = await env.DB.prepare('SELECT contents FROM share_chunks WHERE share_id=? ORDER BY seq').bind(id).all();
  try { return response({ok:true,cards:JSON.parse(rows.results.map(row=>row.contents).join(''))}, 200, origin); }
  catch { return problem('Shared collection could not be read', 500, origin); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url), origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return origin === ALLOWED_ORIGIN ? response({ok:true}, 200, origin) : problem('Origin not allowed', 403, origin);
    if (request.method === 'GET' && url.pathname === '/health') return response({ok:true,service:'cardvault-main-sharing'}, 200, origin);
    if (request.method === 'POST' && url.pathname === '/v1/shares') return publish(request, env, origin);
    const match = request.method === 'GET' && url.pathname.match(/^\/v1\/shares\/([a-f0-9]{32})$/);
    if (match) return readShare(match[1], env, origin);
    return problem('Not found', 404, origin);
  },
  async scheduled(_event, env) {
    const expired = await env.DB.prepare('SELECT id FROM shares WHERE expires_at<=unixepoch() LIMIT 100').all();
    if (!expired.results.length) return;
    await env.DB.batch(expired.results.flatMap(row => [
      env.DB.prepare('DELETE FROM share_chunks WHERE share_id=?').bind(row.id),
      env.DB.prepare('DELETE FROM shares WHERE id=?').bind(row.id)
    ]));
  }
};
