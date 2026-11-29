const $ = (id) => document.getElementById(id);
const hex = (s) => [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, '0')).join('');
const toId = (name) => 'intlchat' + hex(name.trim().toLowerCase());

let peer, me = null, myCountry = '';
const contacts = {};   // id -> {id, name, country, unread}
const chats = {};      // id -> messages
const conns = {};      // id -> DataConnection
const waiters = {};    // id -> reject fn (لما الشخص مش موجود)
let current = null;

function toast(t) {
  const el = $('toast'); el.textContent = t; el.style.display = 'block';
  clearTimeout(toast.t); toast.t = setTimeout(() => (el.style.display = 'none'), 3500);
}

// ---------- Login ----------
$('nameInput').value = localStorage.getItem('intl_name') || '';
$('nameInput').onkeydown = (e) => e.key === 'Enter' && $('joinBtn').click();
$('joinBtn').onclick = () => {
  const name = $('nameInput').value.trim();
  const err = (t) => { $('loginError').textContent = t; $('joinBtn').disabled = false; };
  if (!name) return err('اكتب اسمك');
  if (typeof Peer === 'undefined') return err('مقدرتش أحمّل مكتبة الاتصال. اتأكد من الإنترنت.');
  $('joinBtn').disabled = true; $('loginError').textContent = 'جاري الاتصال...';
  myCountry = $('countryInput').value.trim();

  peer = new Peer(toId(name));
  peer.on('open', () => {
    me = name; localStorage.setItem('intl_name', name);
    $('meName').textContent = name + (myCountry ? ' (' + myCountry + ')' : '');
    $('login').classList.add('hidden'); $('app').classList.remove('hidden');
  });
  peer.on('error', (e) => {
    if (e.type === 'unavailable-id') { peer.destroy(); return err('الاسم مستخدم دلوقتي، اختار اسم تاني'); }
    if (e.type === 'peer-unavailable') {
      const id = (String(e.message).match(/peer\s+(\S+)/) || [])[1];
      if (waiters[id]) waiters[id](new Error('unavailable'));
      if (call && callId === id && !callConnected) endCall(false, 'الشخص مش متصل دلوقتي');
      return;
    }
    if (!me) return err('مشكلة في الاتصال: ' + e.type);
    toast('مشكلة في الاتصال: ' + e.type);
  });
  peer.on('disconnected', () => { if (me && !peer.destroyed) peer.reconnect(); });
  peer.on('connection', setupConn);
  peer.on('call', onCall);
};

// ---------- Contacts / UI ----------
function ensureContact(id, name, country) {
  if (!contacts[id]) contacts[id] = { id, name, country: country || '', unread: 0 };
  else { contacts[id].name = name || contacts[id].name; if (country) contacts[id].country = country; }
  renderUsers();
}
function renderUsers() {
  const ul = $('userList'); ul.innerHTML = '';
  const list = Object.values(contacts);
  if (!list.length) ul.innerHTML = '<li style="cursor:default;color:#94a3b8">لسه مفيش جهات اتصال</li>';
  list.forEach((c) => {
    const li = document.createElement('li');
    if (c.id === current) li.classList.add('active');
    const left = document.createElement('span'); left.textContent = c.name + ' ';
    if (c.country) { const s = document.createElement('small'); s.textContent = '(' + c.country + ')'; left.appendChild(s); }
    li.appendChild(left);
    if (c.unread) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = c.unread; li.appendChild(b); }
    li.onclick = () => openChat(c.id);
    ul.appendChild(li);
  });
}
function openChat(id) {
  current = id; contacts[id].unread = 0;
  $('peerTitle').textContent = contacts[id].name;
  ['msgInput', 'sendBtn', 'recBtn', 'voiceCallBtn', 'videoCallBtn'].forEach((x) => ($(x).disabled = false));
  $('app').classList.add('chatting');
  renderUsers(); renderMessages();
}
$('backBtn').onclick = () => $('app').classList.remove('chatting');
$('addBtn').onclick = () => {
  const name = $('addInput').value.trim();
  if (!name) return;
  const id = toId(name);
  if (id === toId(me)) return toast('ده اسمك انت 😄');
  ensureContact(id, name); $('addInput').value = ''; openChat(id);
};
$('addInput').onkeydown = (e) => e.key === 'Enter' && $('addBtn').click();

function addMsg(id, msg) {
  (chats[id] = chats[id] || []).push(msg);
  if (id === current) renderMessages();
  else if (!msg.mine && msg.kind !== 'sys' && contacts[id]) { contacts[id].unread++; renderUsers(); }
}
function renderMessages() {
  const box = $('messages'); box.innerHTML = '';
  (chats[current] || []).forEach((m) => {
    const d = document.createElement('div');
    d.className = 'msg ' + (m.kind === 'sys' ? 'sys' : m.mine ? 'mine' : 'theirs');
    if (m.kind === 'voice') { const a = document.createElement('audio'); a.controls = true; a.src = m.src; d.appendChild(a); }
    else d.textContent = m.text;
    box.appendChild(d);
  });
  box.scrollTop = box.scrollHeight;
}

// ---------- Data connections (رسائل) ----------
function setupConn(conn) {
  const id = conn.peer;
  if (conn.metadata && conn.metadata.name) ensureContact(id, conn.metadata.name, conn.metadata.country);
  conns[id] = conn;
  conn.on('data', (d) => onData(id, d));
  const clean = () => { if (conns[id] === conn) delete conns[id]; };
  conn.on('close', clean); conn.on('error', clean);
}
function getConn(id) {
  return new Promise((resolve, reject) => {
    const c = conns[id];
    if (c && c.open) return resolve(c);
    const nc = peer.connect(id, { reliable: true, metadata: { name: me, country: myCountry } });
    setupConn(nc);
    const t = setTimeout(() => { delete waiters[id]; reject(new Error('timeout')); }, 10000);
    waiters[id] = (e) => { clearTimeout(t); delete waiters[id]; reject(e); };
    nc.on('open', () => { clearTimeout(t); delete waiters[id]; resolve(nc); });
    nc.on('error', (e) => { clearTimeout(t); delete waiters[id]; reject(e); });
  });
}
async function sendTo(id, payload) {
  try { (await getConn(id)).send(payload); return true; }
  catch { addMsg(id, { kind: 'sys', text: 'الشخص ده مش متصل دلوقتي أو الاسم مكتوب غلط' }); return false; }
}
function onData(id, d) {
  if (!d || !contacts[id]) return;
  if (d.type === 'chat') addMsg(id, { kind: 'text', mine: false, text: String(d.text) });
  if (d.type === 'voice') {
    const blob = new Blob([d.data], { type: d.mime || 'audio/webm' });
    addMsg(id, { kind: 'voice', mine: false, src: URL.createObjectURL(blob) });
  }
}

async function sendText() {
  const text = $('msgInput').value.trim();
  if (!text || !current) return;
  $('msgInput').value = '';
  if (await sendTo(current, { type: 'chat', text })) addMsg(current, { kind: 'text', mine: true, text });
}
$('sendBtn').onclick = sendText;
$('msgInput').onkeydown = (e) => e.key === 'Enter' && sendText();

// ---------- Voice messages ----------
let recorder, chunks = [], recStream;
$('recBtn').onclick = async () => {
  if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
  try { recStream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { return alert('لازم تسمح باستخدام المايك'); }
  chunks = []; recorder = new MediaRecorder(recStream);
  const target = current;
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = async () => {
    recStream.getTracks().forEach((t) => t.stop());
    $('recBtn').classList.remove('recording'); $('recBtn').textContent = '🎤';
    const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
    if (blob.size > 5 * 1024 * 1024) return alert('التسجيل كبير أوي');
    const data = await blob.arrayBuffer();
    if (await sendTo(target, { type: 'voice', mime: blob.type, data }))
      addMsg(target, { kind: 'voice', mine: true, src: URL.createObjectURL(blob) });
  };
  recorder.start();
  $('recBtn').classList.add('recording'); $('recBtn').textContent = '⏹️';
};

// ---------- Calls ----------
let call = null, callId = null, callConnected = false, localStream = null, pendingCall = null, ringTimer;

async function getMedia(video) {
  try { return await navigator.mediaDevices.getUserMedia({ audio: true, video: video ? { facingMode: 'user' } : false }); }
  catch { alert('لازم تسمح باستخدام المايك' + (video ? ' والكاميرا' : '')); return null; }
}
function showCall(video, text) {
  $('callView').classList.remove('hidden');
  $('localVideo').srcObject = localStream;
  $('localVideo').style.display = video ? 'block' : 'none';
  $('camBtn').style.display = video ? 'inline-block' : 'none';
  $('callStatus').textContent = text;
}
function setupCall(c, id, video, text) {
  call = c; callId = id; callConnected = false;
  showCall(video, text);
  c.on('stream', (s) => {
    callConnected = true; clearTimeout(ringTimer);
    $('remoteVideo').srcObject = s; $('callStatus').textContent = 'متصل ✅';
  });
  c.on('close', () => { if (call === c) endCall(false, 'المكالمة انتهت'); });
  c.on('error', () => { if (call === c) endCall(false, 'فشلت المكالمة'); });
}
async function startCall(video) {
  if (call || !current) return;
  const id = current;
  localStream = await getMedia(video); if (!localStream) return;
  const c = peer.call(id, localStream, { metadata: { name: me, country: myCountry, video } });
  setupCall(c, id, video, 'بيتصل بـ ' + contacts[id].name + '...');
  ringTimer = setTimeout(() => { if (!callConnected) endCall(true, 'مفيش رد'); }, 45000);
}
$('voiceCallBtn').onclick = () => startCall(false);
$('videoCallBtn').onclick = () => startCall(true);

function onCall(c) {
  if (call || pendingCall) return c.close();
  pendingCall = c;
  const meta = c.metadata || {};
  ensureContact(c.peer, meta.name || 'مجهول', meta.country);
  $('incomingText').textContent = (meta.name || 'مجهول') + (meta.video ? ' بيكلمك فيديو 🎥' : ' بيكلمك صوت 📞');
  $('incoming').classList.remove('hidden');
  c.on('close', () => { if (pendingCall === c) { pendingCall = null; $('incoming').classList.add('hidden'); } });
}
$('rejectBtn').onclick = () => {
  const c = pendingCall; pendingCall = null; $('incoming').classList.add('hidden'); c && c.close();
};
$('acceptBtn').onclick = async () => {
  const c = pendingCall; if (!c) return;
  pendingCall = null; $('incoming').classList.add('hidden');
  const video = !!(c.metadata && c.metadata.video);
  localStream = await getMedia(video);
  if (!localStream) return c.close();
  c.answer(localStream);
  setupCall(c, c.peer, video, 'جاري الاتصال...');
};

function endCall(notify, note) {
  const c = call, id = callId; call = null; callId = null; callConnected = false;
  clearTimeout(ringTimer);
  if (c && notify) c.close();
  if (note && id && contacts[id]) addMsg(id, { kind: 'sys', text: note });
  if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
  $('remoteVideo').srcObject = null; $('localVideo').srcObject = null;
  $('callView').classList.add('hidden');
  $('muteBtn').classList.remove('off'); $('camBtn').classList.remove('off');
}
$('hangBtn').onclick = () => endCall(true);
$('muteBtn').onclick = () => {
  const t = localStream && localStream.getAudioTracks()[0]; if (!t) return;
  t.enabled = !t.enabled; $('muteBtn').classList.toggle('off', !t.enabled);
};
$('camBtn').onclick = () => {
  const t = localStream && localStream.getVideoTracks()[0]; if (!t) return;
  t.enabled = !t.enabled; $('camBtn').classList.toggle('off', !t.enabled);
};
