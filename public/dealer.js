// Bhaav dealer console. Rings on incoming calls, speaks Bhaav's questions (speechSynthesis),
// listens to the dealer (Web Speech API, hi-IN with en-IN fallback) and sends the words back.

const $ = (sel) => document.querySelector(sel);
const params = new URLSearchParams(location.search);
const dealerId = /^\d+$/.test(params.get('d') ?? '') ? Number(params.get('d')) : null;
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

const state = { dealer: null, source: null, call: null, audio: null, ringTimer: null, lang: 'hi-IN', recognizer: null, speakingTimer: null };

function show(id) {
  for (const s of ['pick', 'offline', 'waiting', 'ringing', 'incall']) $(`#${s}`).hidden = s !== id;
}

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

// ---------------------------------------------------------------- ring tone (WebAudio, no files)
function startRing() {
  stopRing();
  navigator.vibrate?.([400, 200, 400, 1200]);
  const ctx = state.audio;
  const burst = () => {
    if (!ctx) return;
    const t = ctx.currentTime;
    for (const [start, len] of [[0, 0.4], [0.6, 0.4]]) {
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t + start);
      gain.gain.exponentialRampToValueAtTime(0.25, t + start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + start + len);
      gain.connect(ctx.destination);
      for (const f of [440, 480]) {
        const o = ctx.createOscillator();
        o.frequency.value = f;
        o.connect(gain);
        o.start(t + start);
        o.stop(t + start + len);
      }
    }
    navigator.vibrate?.([400, 200, 400]);
  };
  burst();
  state.ringTimer = setInterval(burst, 3000);
}
function stopRing() {
  clearInterval(state.ringTimer);
  state.ringTimer = null;
  navigator.vibrate?.(0);
}

// ---------------------------------------------------------------- speech out
function speak(text, done) {
  clearTimeout(state.speakingTimer);
  if (!('speechSynthesis' in window) || !text) return done();
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'hi-IN';
  const voice = speechSynthesis.getVoices().find((v) => v.lang?.toLowerCase().startsWith('hi'));
  if (voice) u.voice = voice;
  u.rate = 1;
  let finished = false;
  const finish = () => { if (!finished) { finished = true; clearTimeout(state.speakingTimer); done(); } };
  u.onend = finish;
  u.onerror = finish;
  // Some browsers never fire onend; don't leave the dealer stuck.
  state.speakingTimer = setTimeout(finish, 1500 + text.length * 90);
  speechSynthesis.speak(u);
}

// ---------------------------------------------------------------- speech in
function setStatus(text, s = 'idle') {
  const el = $('#call-status');
  el.textContent = text;
  el.dataset.state = s;
}

function stopListening() {
  if (state.recognizer) { state.recognizer.onend = null; try { state.recognizer.abort(); } catch {} }
  state.recognizer = null;
  $('#interim').hidden = true;
}

function listen() {
  if (!state.call || state.call.ended) return;
  if (!SR) { setStatus('Type your reply below.', 'listening'); $('#reply-text').focus(); return; }
  stopListening();
  const r = new SR();
  state.recognizer = r;
  r.lang = state.lang;
  r.interimResults = true;
  r.maxAlternatives = 1;
  let finalText = '';
  setStatus('Listening. Speak now.', 'listening');
  r.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) finalText += e.results[i][0].transcript; else interim += e.results[i][0].transcript;
    }
    const el = $('#interim');
    el.hidden = !(finalText + interim);
    el.textContent = finalText + interim;
  };
  r.onerror = (e) => {
    if (e.error === 'language-not-supported' && state.lang === 'hi-IN') {
      state.lang = 'en-IN';
      stopListening();
      return listen();
    }
    stopListening();
    if (e.error === 'no-speech') return sendReply('');
    setStatus(e.error === 'not-allowed' ? 'Microphone is blocked. Type your reply below.' : `Voice stopped (${e.error}). Type your reply below.`);
  };
  r.onend = () => {
    stopListening();
    const text = finalText.trim();
    if (text) sendReply(text);
    else setStatus('Didn’t catch that. Tap Speak or type.', 'idle');
  };
  try { r.start(); } catch { setStatus('Couldn’t start the microphone. Type your reply below.'); }
}

async function sendReply(text) {
  if (!state.call) return;
  if (text) addLine('dealer', text);
  setStatus('Sending…');
  try {
    await api(`/api/dealer/${dealerId}/calls/${state.call.callId}/reply`, { text });
  } catch (err) {
    setStatus(err.message);
  }
}

// ---------------------------------------------------------------- call UI
function addLine(who, text) {
  const li = document.createElement('li');
  li.className = who === 'agent' ? 'agent' : 'dealer-line';
  const w = document.createElement('span');
  w.className = 'who';
  w.textContent = who === 'agent' ? 'Bhaav' : 'You';
  li.append(w, document.createTextNode(text));
  $('#convo').append(li);
  li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function onIncoming(d) {
  if (state.call && !state.call.ended) return; // already busy on a call
  state.call = { ...d, ended: false };
  $('#ring-from').textContent = `${d.from}${d.purpose === 'confirm' ? ' · order confirmation' : d.purpose === 'followup' ? ' · follow-up' : ''}`;
  $('#ring-part').textContent = d.part;
  $('#ring-qty').textContent = d.qty ? `${d.qty} piece${d.qty === 1 ? '' : 's'}` : '';
  $('#ring-req').textContent = d.request ? `“${d.request}”` : '';
  show('ringing');
  startRing();
  document.title = 'Ringing · Bhaav Dealer';
}

async function answer() {
  stopRing();
  const c = state.call;
  $('#convo').replaceChildren();
  $('#call-from').textContent = c.from;
  $('#call-part').textContent = `${c.part}${c.qty ? ` × ${c.qty}` : ''}`;
  show('incall');
  setStatus('Connecting…');
  document.title = 'On call · Bhaav Dealer';
  try {
    await api(`/api/dealer/${dealerId}/calls/${c.callId}/answer`, {});
  } catch (err) {
    setStatus(err.message);
  }
}

function onSay(d) {
  if (!state.call || d.callId !== state.call.callId) return;
  addLine('agent', d.text);
  stopListening();
  setStatus('Bhaav is speaking…', 'speaking');
  speak(d.speak || d.text, () => (d.listen ? listen() : setStatus('')));
}

function onHangup(d) {
  if (!state.call || d.callId !== state.call.callId) return;
  stopRing();
  stopListening();
  state.call.ended = true;
  const why = d.reason ? ` (${d.reason})` : '';
  $('#last-call').textContent = `Last call: ${state.call.part}, ${d.outcome === 'completed' ? 'finished' : d.outcome.replace('_', ' ')}${why}.`;
  // Let the goodbye finish speaking before switching screens.
  const back = () => { if (state.call?.ended) { state.call = null; show('waiting'); document.title = 'Bhaav Dealer'; } };
  if ($('#incall').hidden) back(); else setTimeout(back, speechSynthesis?.speaking ? 3500 : 1200);
}

// ---------------------------------------------------------------- connection
function goOnline() {
  // This tap is the user gesture that lets us play the ring tone and use the microphone.
  try { state.audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { state.audio = null; }
  speechSynthesis?.getVoices();
  connect();
  show('waiting');
}

function connect() {
  state.source?.close();
  const src = new EventSource(`/api/dealer/${dealerId}/stream`);
  state.source = src;
  const on = (t, fn) => src.addEventListener(t, (e) => fn(JSON.parse(e.data)));
  src.onopen = () => setPresence(true);
  src.onerror = () => setPresence(false); // EventSource reconnects by itself
  on('hello', () => setPresence(true));
  on('incoming', onIncoming);
  on('taken', (d) => { if (state.call?.callId === d.callId && !$('#ringing').hidden) { stopRing(); state.call = null; show('waiting'); } });
  on('say', onSay);
  on('hangup', onHangup);
}

function setPresence(on) {
  const p = $('#presence');
  p.dataset.on = String(on);
  p.textContent = on ? 'Online' : 'Offline';
}

async function boot() {
  if (dealerId == null) {
    show('pick');
    try {
      const { dealers, consoles } = await api('/api/dealers');
      if (!consoles) $('#dealer-list').replaceChildren(Object.assign(document.createElement('li'), { textContent: 'Dealer consoles are off in this mode.' }));
      else {
        $('#dealer-list').replaceChildren(...dealers.map((d) => {
          const a = document.createElement('a');
          a.href = `dealer.html?d=${d.id}`;
          a.innerHTML = '<span><strong></strong><br><span class="area"></span></span>';
          a.querySelector('strong').textContent = d.name;
          a.querySelector('.area').textContent = d.area;
          if (d.online) a.append(Object.assign(document.createElement('span'), { className: 'on', textContent: 'Online now' }));
          const li = document.createElement('li');
          li.append(a);
          return li;
        }));
      }
    } catch (err) {
      $('#dealer-list').textContent = err.message;
    }
    return;
  }

  try {
    const { dealers, consoles } = await api('/api/dealers');
    state.dealer = dealers.find((d) => d.id === dealerId);
    if (!state.dealer) throw new Error('No dealer with that number. Pick one from the list.');
    if (!consoles) throw new Error('Dealer consoles are off in this mode.');
    $('#me-name').textContent = state.dealer.name;
    $('#me-area').textContent = state.dealer.area;
    document.title = `${state.dealer.name.replace(/\s*\(Fictional\)$/, '')} · Bhaav Dealer`;
    show('offline');
    if (!SR) $('#offline-note').textContent = 'Voice replies need Chrome or Edge. You can still type replies.';
  } catch (err) {
    show('offline');
    $('#me-name').textContent = 'Can’t open this console';
    $('#offline-note').textContent = err.message;
    $('#go-online').hidden = true;
  }

  $('#go-online').addEventListener('click', goOnline);
  $('#answer').addEventListener('click', answer);
  $('#decline').addEventListener('click', async () => {
    stopRing();
    const c = state.call;
    state.call = null;
    show('waiting');
    if (c) await api(`/api/dealer/${dealerId}/calls/${c.callId}/decline`, {}).catch(() => {});
  });
  $('#hangup').addEventListener('click', async () => {
    const c = state.call;
    stopListening();
    speechSynthesis?.cancel();
    if (c) await api(`/api/dealer/${dealerId}/calls/${c.callId}/hangup`, {}).catch(() => {});
  });
  $('#listen').addEventListener('click', listen);
  $('#reply-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#reply-text').value.trim();
    if (!text) return;
    $('#reply-text').value = '';
    stopListening();
    sendReply(text);
  });
}

boot();
