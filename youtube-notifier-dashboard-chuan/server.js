require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const axios = require('axios');
const xml2js = require('xml2js');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || 'change_this_secret_now';
const APP_BASE_URL = (process.env.APP_BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const CHECK_INTERVAL_CRON = process.env.CHECK_INTERVAL_CRON || '*/1 * * * *';

const DATA_DIR = path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const GROUPS_FILE = path.join(DATA_DIR, 'groups.json');
const CHANNELS_FILE = path.join(DATA_DIR, 'channels.json');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '500kb' }));
app.set('trust proxy', 1);
app.use(session({
  name: 'yt_dashboard_sid',
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 24 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, 'public')));

function readJson(file, fallback) {
  try { if (!fs.existsSync(file)) return fallback; return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return fallback; }
}
function writeJson(file, data) { fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8'); }
function sha(text) { return crypto.createHash('sha256').update(String(text)).digest('hex'); }
function mask(text = '') { if (!text) return ''; return text.length <= 10 ? '••••••••' : text.slice(0,4) + '••••••••' + text.slice(-4); }
function cleanUser(u) { return u ? { id: u.id, username: u.username, email: u.email, role: u.role || 'admin' } : null; }

async function ensureDefaultAdmin() {
  const db = readJson(USERS_FILE, { users: [] });
  if (db.users && db.users.length) return;
  const passwordHash = await bcrypt.hash(process.env.DEFAULT_ADMIN_PASSWORD || 'Admin@123456789', 12);
  db.users = [{
    id: crypto.randomUUID(),
    username: process.env.DEFAULT_ADMIN_USERNAME || 'admin',
    email: process.env.DEFAULT_ADMIN_EMAIL || 'admin@example.com',
    role: 'admin', passwordHash,
    createdAt: new Date().toISOString(), resetTokenHash: null, resetExpiresAt: null
  }];
  writeJson(USERS_FILE, db);
  console.log('Created default admin:', db.users[0].username);
}
function getUserById(id) { return (readJson(USERS_FILE, { users: [] }).users || []).find(u => u.id === id) || null; }
function getUserByLogin(login) {
  const v = String(login || '').trim().toLowerCase();
  return (readJson(USERS_FILE, { users: [] }).users || []).find(u => String(u.username).toLowerCase() === v || String(u.email).toLowerCase() === v) || null;
}
function updateUser(id, patch) {
  const db = readJson(USERS_FILE, { users: [] });
  const i = (db.users || []).findIndex(u => u.id === id); if (i < 0) return null;
  db.users[i] = { ...db.users[i], ...patch }; writeJson(USERS_FILE, db); return db.users[i];
}
function requireLogin(req, res, next) {
  const user = req.session.userId ? getUserById(req.session.userId) : null;
  if (!user) return res.status(401).json({ ok: false, error: 'Bạn cần đăng nhập.' });
  req.user = user; next();
}
async function sendResetMail(to, link) {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.log('SMTP chưa cấu hình. Link reset:', link);
    return { sent: false, link };
  }
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 465),
    secure: String(process.env.SMTP_SECURE || 'true') === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
  await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to,
    subject: 'Đặt lại mật khẩu YouTube Notify',
    html: `<div style="font-family:Arial;max-width:560px;margin:auto;padding:24px"><h2>Đặt lại mật khẩu</h2><p>Link có hiệu lực 30 phút.</p><p><a href="${link}" style="background:#8a35e6;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Đặt lại mật khẩu</a></p><p style="word-break:break-all">${link}</p></div>`
  });
  return { sent: true };
}

function groups() { return readJson(GROUPS_FILE, { groups: [] }).groups || []; }
function saveGroups(data) { writeJson(GROUPS_FILE, { groups: data }); }
function channels() { return readJson(CHANNELS_FILE, { channels: [] }).channels || []; }
function saveChannels(data) { writeJson(CHANNELS_FILE, { channels: data }); }
function appState() { return readJson(STATE_FILE, { lastVideoIds: {}, logs: [], lastCheckedAt: null }); }
function saveAppState(data) { writeJson(STATE_FILE, data); }

async function resolveChannelId(input) {
  const raw = String(input || '').trim(); if (!raw) throw new Error('Thiếu link kênh YouTube.');
  let m = raw.match(/^(UC[a-zA-Z0-9_-]{20,})$/) || raw.match(/youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{20,})/) || raw.match(/[?&]channel_id=(UC[a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  let url = raw;
  if (raw.startsWith('@')) url = `https://www.youtube.com/${raw}`;
  if (!/^https?:\/\//i.test(url) && raw.includes('@')) url = `https://www.youtube.com/${raw.replace(/^\/+/, '')}`;
  if (/^https?:\/\/(www\.)?youtube\.com\//i.test(url)) {
    const html = (await axios.get(url, { timeout: 15000, headers: { 'User-Agent': 'Mozilla/5.0 YouTube Notify' } })).data;
    const patterns = [/"channelId":"(UC[a-zA-Z0-9_-]{20,})"/, /"externalId":"(UC[a-zA-Z0-9_-]{20,})"/, /\/channel\/(UC[a-zA-Z0-9_-]{20,})/];
    for (const p of patterns) { const mm = html.match(p); if (mm) return mm[1]; }
  }
  throw new Error('Không tìm được Channel ID. Hãy dán ID bắt đầu bằng UC...');
}
async function latestVideo(channelId) {
  const url = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
  const response = await axios.get(url, { timeout: 15000, headers: { 'User-Agent': 'YouTube Notify' } });
  const parsed = await xml2js.parseStringPromise(response.data, { explicitArray: false, mergeAttrs: true });
  const entry = parsed?.feed?.entry; if (!entry) return null;
  const item = Array.isArray(entry) ? entry[0] : entry;
  const videoId = item['yt:videoId'] || item.videoId || '';
  return { videoId, title: item.title || 'Video mới', link: item.link?.href || `https://www.youtube.com/watch?v=${videoId}`, published: item.published || '' };
}
function safeHtml(s) { return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
async function sendTelegram(botToken, chatId, text) {
  await axios.post(`https://api.telegram.org/bot${botToken}/sendMessage`, { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: false }, { timeout: 15000 });
}
async function checkChannels({ force = false } = {}) {
  const cs = channels(); const gs = groups(); const st = appState(); const logs = [];
  for (const c of cs) {
    if (!c.active) continue;
    const g = gs.find(x => x.id === c.groupId);
    if (!g) { logs.push({ level:'warning', message:`${c.url}: chưa có group Telegram.` }); continue; }
    try {
      const v = await latestVideo(c.channelId); if (!v?.videoId) continue;
      c.latestVideo = v.link; c.latestTitle = v.title; c.lastPublishedAt = v.published; c.lastCheckedAt = new Date().toISOString();
      const last = st.lastVideoIds[c.id];
      if (!last) { st.lastVideoIds[c.id] = v.videoId; logs.push({ level:'info', message:`${c.url}: lần đầu lưu video mới nhất.` }); continue; }
      if (force || last !== v.videoId) {
        await sendTelegram(g.botToken, g.chatId, `🔔 <b>Kênh YouTube vừa ra video mới!</b>\n\n🎬 ${safeHtml(v.title)}\n\n▶️ ${v.link}`);
        st.lastVideoIds[c.id] = v.videoId; logs.push({ level:'success', message:`Đã gửi: ${v.title}` });
      } else logs.push({ level:'info', message:`${c.url}: chưa có video mới.` });
    } catch (e) { logs.push({ level:'error', message:`${c.url}: ${e.message}` }); }
  }
  saveChannels(cs); st.lastCheckedAt = new Date().toISOString(); st.logs = [...logs, ...(st.logs || [])].slice(0,100); saveAppState(st); return { logs, state: st };
}

app.get('/api/auth/me', (req,res)=>res.json({ ok:true, user: cleanUser(req.session.userId ? getUserById(req.session.userId) : null) }));
app.post('/api/auth/login', async (req,res)=>{
  try { const user = getUserByLogin(req.body.login); if (!user) throw new Error('Sai tài khoản hoặc mật khẩu.');
    const ok = await bcrypt.compare(String(req.body.password || ''), user.passwordHash); if (!ok) throw new Error('Sai tài khoản hoặc mật khẩu.');
    req.session.userId = user.id; res.json({ ok:true, user: cleanUser(user) });
  } catch(e) { res.status(401).json({ ok:false, error:e.message }); }
});
app.post('/api/auth/logout', requireLogin, (req,res)=>req.session.destroy(()=>{res.clearCookie('yt_dashboard_sid');res.json({ok:true});}));
app.post('/api/auth/forgot-password', async (req,res)=>{
  try { const email = String(req.body.email || '').trim().toLowerCase(); if (!email.includes('@')) throw new Error('Email không hợp lệ.');
    const user = getUserByLogin(email); if (!user) return res.json({ ok:true, message:'Nếu email tồn tại, hệ thống sẽ gửi link đặt lại mật khẩu.' });
    const token = crypto.randomBytes(32).toString('hex'); updateUser(user.id, { resetTokenHash: sha(token), resetExpiresAt: new Date(Date.now()+30*60*1000).toISOString() });
    const link = `${APP_BASE_URL}/reset-password.html?token=${token}`; const result = await sendResetMail(user.email, link);
    res.json({ ok:true, message: result.sent ? 'Đã gửi email đặt lại mật khẩu.' : 'SMTP chưa cấu hình. Link reset hiển thị trong logs.', devResetLink: result.sent ? undefined : result.link });
  } catch(e) { res.status(400).json({ ok:false, error:e.message }); }
});
app.post('/api/auth/reset-password', async (req,res)=>{
  try { const token = String(req.body.token || ''); const password = String(req.body.password || ''); if (password.length < 8) throw new Error('Mật khẩu tối thiểu 8 ký tự.');
    const db = readJson(USERS_FILE, { users: [] }); const user = (db.users || []).find(u => u.resetTokenHash === sha(token) && u.resetExpiresAt && new Date(u.resetExpiresAt).getTime() > Date.now());
    if (!user) throw new Error('Link reset không hợp lệ hoặc đã hết hạn.'); updateUser(user.id, { passwordHash: await bcrypt.hash(password, 12), resetTokenHash: null, resetExpiresAt: null }); res.json({ ok:true, message:'Đổi mật khẩu thành công.' });
  } catch(e) { res.status(400).json({ ok:false, error:e.message }); }
});

app.get('/api/dashboard', requireLogin, (req,res)=>{
  const gs = groups(); const cs = channels();
  res.json({ ok:true, user: cleanUser(req.user), groups: gs.map(g=>({ ...g, botToken: undefined, botTokenMasked: mask(g.botToken), channelCount: cs.filter(c=>c.groupId===g.id).length })), channels: cs.map(c=>({ ...c, groupName: gs.find(g=>g.id===c.groupId)?.name || 'Chưa chọn group' })), state: appState() });
});
app.post('/api/groups', requireLogin, (req,res)=>{
  try { const name = String(req.body.name || '').trim(); const chatId = String(req.body.chatId || '').trim(); const botToken = String(req.body.botToken || '').trim(); if(!name||!chatId||!botToken) throw new Error('Thiếu tên group, Chat ID hoặc Bot Token.');
    const gs = groups(); gs.push({ id: crypto.randomUUID(), name, chatId, botToken, createdAt: new Date().toISOString() }); saveGroups(gs); res.json({ ok:true });
  } catch(e) { res.status(400).json({ ok:false, error:e.message }); }
});
app.put('/api/groups/:id', requireLogin, (req,res)=>{ const gs=groups(); const i=gs.findIndex(g=>g.id===req.params.id); if(i<0) return res.status(404).json({ok:false,error:'Không tìm thấy group.'}); if(req.body.name!==undefined) gs[i].name=String(req.body.name); if(req.body.chatId!==undefined) gs[i].chatId=String(req.body.chatId); if(req.body.botToken) gs[i].botToken=String(req.body.botToken); saveGroups(gs); res.json({ok:true}); });
app.delete('/api/groups/:id', requireLogin, (req,res)=>{ saveGroups(groups().filter(g=>g.id!==req.params.id)); saveChannels(channels().map(c=>c.groupId===req.params.id?{...c,groupId:''}:c)); res.json({ok:true}); });
app.post('/api/test-group/:id', requireLogin, async (req,res)=>{ try { const g=groups().find(x=>x.id===req.params.id); if(!g) throw new Error('Không tìm thấy group.'); await sendTelegram(g.botToken,g.chatId,'✅ Test thành công! Telegram đã nhận tin từ YouTube Notify.'); res.json({ok:true,message:'Đã gửi tin test.'}); } catch(e){res.status(400).json({ok:false,error:e.message});} });
app.post('/api/channels', requireLogin, async (req,res)=>{
  try { const url=String(req.body.url||'').trim(); const groupId=String(req.body.groupId||'').trim(); if(!url) throw new Error('Thiếu link kênh.'); const channelId=await resolveChannelId(url); const cs=channels(); if(cs.some(c=>c.channelId===channelId)) throw new Error('Kênh này đã tồn tại.'); cs.push({ id:crypto.randomUUID(), name:String(req.body.name||url), url, channelId, groupId, active:req.body.active!==false, favorite:false, latestVideo:'', latestTitle:'', lastPublishedAt:'', createdAt:new Date().toISOString() }); saveChannels(cs); res.json({ok:true});
  } catch(e){res.status(400).json({ok:false,error:e.message});}
});
app.put('/api/channels/:id', requireLogin, (req,res)=>{ const cs=channels(); const i=cs.findIndex(c=>c.id===req.params.id); if(i<0) return res.status(404).json({ok:false,error:'Không tìm thấy kênh.'}); ['name','groupId'].forEach(k=>{if(req.body[k]!==undefined) cs[i][k]=String(req.body[k]);}); ['active','favorite'].forEach(k=>{if(req.body[k]!==undefined) cs[i][k]=Boolean(req.body[k]);}); saveChannels(cs); res.json({ok:true}); });
app.delete('/api/channels/:id', requireLogin, (req,res)=>{ saveChannels(channels().filter(c=>c.id!==req.params.id)); res.json({ok:true}); });
app.delete('/api/channels', requireLogin, (req,res)=>{ saveChannels([]); res.json({ok:true}); });
app.post('/api/check-now', requireLogin, async (req,res)=>{ const result=await checkChannels({ force:Boolean(req.body.force) }); res.json({ok:true,...result}); });

cron.schedule(CHECK_INTERVAL_CRON, async ()=>{ try { await checkChannels(); } catch(e) { console.error('Cron error:', e.message); } });
ensureDefaultAdmin().then(()=>app.listen(PORT, ()=>console.log(`Dashboard running at http://localhost:${PORT}`)));
