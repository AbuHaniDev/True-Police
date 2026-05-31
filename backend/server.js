const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const { nanoid } = require('nanoid');

const app = express();
const PORT = process.env.PORT || 10000;
const JWT_SECRET = process.env.JWT_SECRET || 'CHANGE_THIS_JWT_SECRET';
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'ChangeMe123!';
const FIVEM_SECRET = process.env.FIVEM_SECRET || 'CHANGE_THIS_FIVEM_SECRET';
const DB_FILE = path.join(__dirname, 'data', 'db.json');

app.use(cors());
app.use(express.json({ limit: '5mb' }));

const defaultContent = [];

const defaultAnnouncements = [];

function baseDb(){
  return {
    settings:{
      siteTitle:'True Reality RP Police Department',
      siteDescription:'Official department records display name, unit, rank, CitizenID, and current duty status.'
    },
    content: defaultContent,
    announcements: defaultAnnouncements,
    roster:[],
    actions:[],
    lastSync:null
  };
}
function ensureDbFile(){
  const dir = path.dirname(DB_FILE);
  if(!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive:true });
  if(!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify(baseDb(), null, 2));
}
function normalizeDb(db){
  const incoming = db || {};
  const next = { ...baseDb(), ...incoming };
  next.settings = { ...baseDb().settings, ...(incoming.settings ? incoming.settings : {}) };

  // Important: only seed default content when the database does not have
  // a content array yet. If command staff deletes every regulation, keep
  // the list empty instead of restoring the demo defaults.
  const hasContentArray = Array.isArray(incoming.content);
  if(hasContentArray) {
    next.content = incoming.content;
  } else if(Array.isArray(incoming.rules)) {
    next.content = incoming.rules.map((r,i)=>({
      id:r.id || nanoid(8),
      type:'rules',
      title:r.title || 'Rule',
      body:r.body || r.url || '',
      sort:i+1,
      updatedAt:new Date().toISOString()
    }));
  } else {
    next.content = defaultContent;
  }

  if(Array.isArray(incoming.announcements)) next.announcements = incoming.announcements; else next.announcements = [];
  if(!Array.isArray(next.roster)) next.roster = [];
  if(!Array.isArray(next.actions)) next.actions = [];
  return next;
}
function readDb(){
  ensureDbFile();
  try { return normalizeDb(JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))); }
  catch { const db = baseDb(); writeDb(db); return db; }
}
function writeDb(db){ fs.writeFileSync(DB_FILE, JSON.stringify(normalizeDb(db), null, 2)); }
function auth(req,res,next){
  const token = (req.headers.authorization||'').replace('Bearer ', '');
  try{ req.user = jwt.verify(token, JWT_SECRET); next(); } catch { res.status(401).json({error:'Unauthorized'}); }
}
function fivemAuth(req,res,next){
  const secret = req.headers['x-fivem-secret'];
  if(secret !== FIVEM_SECRET) return res.status(401).json({error:'Bad FiveM secret'});
  next();
}
function cleanOfficer(o){
  return {
    citizenid: String(o.citizenid || '').trim(),
    name: String(o.name || 'Unknown'),
    unit: String(o.unit || o.callsign || 'NO TAG'),
    rank: String(o.rank || 'Cadet'),
    gradeLevel: Number.isFinite(Number(o.gradeLevel)) ? Number(o.gradeLevel) : 0,
    job: String(o.job || 'police'),
    onduty: !!o.onduty,
    online: !!o.online,
    discord: String(o.discord || ''),
    source: o.source || null,
    lastSeen: o.lastSeen || new Date().toISOString()
  };
}
function sortContent(items){ return [...(items||[])].sort((a,b)=>(Number(a.sort)||0)-(Number(b.sort)||0) || String(a.title||'').localeCompare(String(b.title||''))); }

app.get('/', (_,res)=>res.json({ ok:true, service:'True Reality RP Police Department' }));
app.get('/api/health', (_,res)=>res.json({ok:true, time:new Date().toISOString()}));
app.post('/api/auth/login', (req,res)=>{
  const { username, password } = req.body || {};
  if(username !== ADMIN_USERNAME || password !== ADMIN_PASSWORD) return res.status(401).json({error:'Invalid username or password'});
  res.json({ token: jwt.sign({ username, role:'admin' }, JWT_SECRET, { expiresIn:'12h' }) });
});
app.get('/api/public/state', (_,res)=>{
  const db = readDb();
  const lastSyncTime = db.lastSync ? new Date(db.lastSync).getTime() : 0;
  const recordsFresh = !!lastSyncTime && (Date.now() - lastSyncTime) <= 125000;
  const roster = (db.roster || []).map(o => ({
    ...o,
    online: recordsFresh && o.online === true,
    onduty: recordsFresh && o.online === true && o.onduty === true
  }));
  res.json({
    settings:db.settings||{},
    content:sortContent(db.content||[]),
    announcements:[...(db.announcements||[])].sort((a,b)=>(b.pinned===true)-(a.pinned===true) || String(b.createdAt||'').localeCompare(String(a.createdAt||''))),
    roster,
    lastSync:db.lastSync||null,
    recordsFresh
  });
});

app.put('/api/admin/settings', auth, (req,res)=>{
  const db=readDb(); db.settings={...(db.settings||{}), ...req.body}; writeDb(db); res.json({ok:true, settings:db.settings});
});
app.post('/api/admin/content', auth, (req,res)=>{
  const {title,body,type,sort}=req.body||{}; if(!title) return res.status(400).json({error:'Title required'});
  const db=readDb(); db.content=db.content||[];
  const item={id:nanoid(8), title:String(title), body:String(body||''), type:String(type||'rules'), sort:Number(sort)||db.content.length+1, updatedAt:new Date().toISOString()};
  db.content.push(item); writeDb(db); res.json({ok:true, item});
});
app.put('/api/admin/content/:id', auth, (req,res)=>{
  const db=readDb(); let found=false;
  db.content=(db.content||[]).map(item=>{
    if(item.id!==req.params.id) return item;
    found=true;
    return {...item, ...req.body, id:item.id, sort:Number(req.body.sort ?? item.sort) || 0, updatedAt:new Date().toISOString()};
  });
  if(!found) return res.status(404).json({error:'Not found'});
  writeDb(db); res.json({ok:true});
});
app.delete('/api/admin/content/:id', auth, (req,res)=>{
  const db=readDb(); db.content=(db.content||[]).filter(x=>x.id!==req.params.id); writeDb(db); res.json({ok:true});
});
app.post('/api/admin/announcements', auth, (req,res)=>{
  const {title,body,pinned}=req.body||{}; if(!title) return res.status(400).json({error:'Title required'});
  const db=readDb(); db.announcements=db.announcements||[];
  const item={id:nanoid(8), title:String(title), body:String(body||''), pinned:!!pinned, createdAt:new Date().toISOString()};
  db.announcements.push(item); writeDb(db); res.json({ok:true, item});
});
app.put('/api/admin/announcements/:id', auth, (req,res)=>{
  const db=readDb(); let found=false;
  db.announcements=(db.announcements||[]).map(item=> item.id===req.params.id ? (found=true, {...item, ...req.body, id:item.id}) : item);
  if(!found) return res.status(404).json({error:'Not found'});
  writeDb(db); res.json({ok:true});
});
app.delete('/api/admin/announcements/:id', auth, (req,res)=>{
  const db=readDb(); db.announcements=(db.announcements||[]).filter(x=>x.id!==req.params.id); writeDb(db); res.json({ok:true});
});
// Backward compatibility for old frontend, if deployed by mistake
app.post('/api/admin/rules', auth, (req,res)=>{
  req.body.type='rules';
  const {title,body,url}=req.body||{}; if(!title) return res.status(400).json({error:'Title required'});
  const db=readDb(); const item={id:nanoid(8), title:String(title), body:String(body||url||''), type:'rules', sort:(db.content||[]).length+1, updatedAt:new Date().toISOString()};
  db.content.push(item); writeDb(db); res.json({ok:true, item});
});
app.delete('/api/admin/rules/:id', auth, (req,res)=>{
  const db=readDb(); db.content=(db.content||[]).filter(x=>x.id!==req.params.id); writeDb(db); res.json({ok:true});
});

app.post('/api/admin/actions', auth, (req,res)=>{
  const {citizenid,type,payload}=req.body||{}; if(!citizenid||!type) return res.status(400).json({error:'citizenid and type required'});
  const db=readDb(); db.actions=db.actions||[];
  const action = { id:nanoid(10), citizenid:String(citizenid), type:String(type), payload:payload||{}, status:'pending', createdAt:new Date().toISOString() };
  db.actions.push(action); writeDb(db); res.json({ok:true, action});
});

app.post('/api/fivem/sync-roster', fivemAuth, (req,res)=>{
  const incoming = Array.isArray(req.body.roster) ? req.body.roster : [];
  const roster = incoming.map(cleanOfficer).filter(x=>x.citizenid);
  const db = readDb();
  db.roster = roster.sort((a,b)=> (b.gradeLevel||0) - (a.gradeLevel||0) || (a.unit||'').localeCompare(b.unit||''));
  db.lastSync = new Date().toISOString();
  writeDb(db); res.json({ok:true, count:db.roster.length});
});
app.get('/api/fivem/actions', fivemAuth, (req,res)=>{
  const db=readDb(); const pending=(db.actions||[]).filter(a=>a.status==='pending').slice(0,25); res.json({actions:pending});
});
app.post('/api/fivem/actions/:id/done', fivemAuth, (req,res)=>{
  const db=readDb(); db.actions=(db.actions||[]).map(a=> a.id===req.params.id ? {...a,status:'done',result:req.body||{},doneAt:new Date().toISOString()} : a); writeDb(db); res.json({ok:true});
});
app.post('/api/fivem/actions/:id/fail', fivemAuth, (req,res)=>{
  const db=readDb(); db.actions=(db.actions||[]).map(a=> a.id===req.params.id ? {...a,status:'failed',error:(req.body||{}).error||'failed',doneAt:new Date().toISOString()} : a); writeDb(db); res.json({ok:true});
});

app.listen(PORT, ()=> console.log(`True Reality Police API running on ${PORT}`));
