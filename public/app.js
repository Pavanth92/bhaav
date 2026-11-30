// Bhaav front end. Plain JS, no build step.

import { isYes, isNo, requestReadback, rankingSummary } from './intents.js';

const $ = (sel) => document.querySelector(sel);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
  return n;
};
const inr = (n) => {
  if (n == null) return '—';
  const whole = Number.isInteger(Number(n));
  return `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
};
const hours = (h) => {
  if (h == null) return null;
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h <= 4) return `${Number(h.toFixed(1))} h`;
  // Long waits read better as a time: "by 6 pm", "by tomorrow 10 am".
  const at = new Date(Date.now() + h * 3600000);
  const fmt = (o) => at.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...o });
  const dayOf = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const days = Math.round((Date.parse(dayOf(at)) - Date.parse(dayOf(new Date()))) / 86400000);
  const time = fmt({ hour: 'numeric', minute: at.getMinutes() ? '2-digit' : undefined }).toLowerCase();
  return days <= 0 ? `by ${time}` : days === 1 ? `by tomorrow ${time}` : `by ${fmt({ day: 'numeric', month: 'short' })}`;
};
const FIELD_LABEL = { in_stock: 'Stock', qty: 'Quantity', unit_price: 'Price', gst_included: 'GST', eta_hours: 'ETA', brand: 'Brand', spec_match: 'Spec' };

const state = {
  mode: null,          // 'simulated' | 'live'
  draft: null,         // parsed request before calling
  requestId: null,
  dealers: new Map(),  // dealerId -> dealer card state (quote / follow-up calls)
  ranking: null,
  order: null,
  confirming: null,
  micMode: 'request',  // 'request' | 'confirm' | 'calling' | 'approve' | 'off'
  voiceUsed: false,    // the buyer has spoken at least once: talk back and keep listening
  spokenTopPick: null, // dealer id of the top pick we last read out
  lang: 'hi-IN',
  source: null,
  roster: [],          // every saved dealer, for the desktop "Your dealers" panel
};

// ---------------------------------------------------------------- API
async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || `Request failed (${res.status})`), { status: res.status, body: json });
  return json;
}

// ---------------------------------------------------------------- speech
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognizer = null;

function setStatus(text) { $('#mic-status').textContent = text; }
function setHeard(text) { const h = $('#heard'); h.hidden = !text; h.textContent = text || ''; }

function setLang(lang) {
  state.lang = lang;
  document.querySelectorAll('.lang button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
}

function stopListening() {
  if (recognizer) { recognizer.onend = null; try { recognizer.abort(); } catch {} }
  recognizer = null;
  $('#mic').setAttribute('aria-pressed', 'false');
  $('#mic .mic-label').textContent = 'Speak';
}

function listen() {
  if (!SR) return;
  if (recognizer) return stopListening();
  const r = new SR();
  recognizer = r;
  r.lang = state.lang;
  r.interimResults = true;
  r.maxAlternatives = 1;
  let finalText = '';
  state.voiceUsed = true;
  $('#mic').setAttribute('aria-pressed', 'true');
  $('#mic .mic-label').textContent = 'Listening';
  setStatus(state.lang === 'hi-IN' ? 'Sun rahe hain… bolna shuru kariye.' : 'Listening… start speaking.');

  r.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;
      if (e.results[i].isFinal) finalText += t; else interim += t;
    }
    setHeard((finalText + interim).trim());
  };
  r.onerror = (e) => {
    if (e.error === 'language-not-supported' && state.lang === 'hi-IN') {
      setLang('en-IN');
      stopListening();
      setStatus('Hindi voice isn’t available in this browser. Switched to English (India).');
      return listen();
    }
    stopListening();
    const msg = {
      'not-allowed': 'Microphone is blocked. Allow microphone access, or type instead.',
      'service-not-allowed': 'Microphone is blocked. Allow microphone access, or type instead.',
      'no-speech': 'Didn’t hear anything. Press the button and speak again.',
      'audio-capture': 'No microphone found. Type instead.',
      network: 'Voice needs an internet connection. Type instead.',
    }[e.error] || `Voice stopped (${e.error}). Type instead.`;
    setStatus(msg);
    if (e.error !== 'no-speech') $('#type-box').open = true;
  };
  r.onend = () => {
    stopListening();
    const text = finalText.trim();
    if (!text) return;
    setStatus('');
    handleSpeech(text);
  };
  try { r.start(); } catch (err) { stopListening(); setStatus(`Couldn’t start the microphone: ${err.message}`); }
}

function handleSpeech(text) {
  if (state.micMode === 'approve') return approveByVoice(text);
  if (state.micMode === 'confirm') {
    // "haan, call karo" starts the calls; "nahi" opens Edit; anything longer is a new request.
    if (isYes(text) && text.trim().split(/\s+/).length <= 5) { setHeard(text); return callDealers(); }
    if (isNo(text) && text.trim().split(/\s+/).length <= 5) { setHeard(text); openEdit(); return setStatus('Change what’s wrong, then Save.'); }
  }
  readRequest(text);
}

// ---------------------------------------------------------------- speech out
/** Say something to the buyer in Hindi, then run `then` (e.g. start listening). Silent if no TTS. */
function speakOut(text, then = () => {}) {
  if (!('speechSynthesis' in window) || !text) return then();
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'hi-IN';
  const voice = speechSynthesis.getVoices().find((v) => v.lang?.toLowerCase().startsWith('hi'));
  if (voice) u.voice = voice;
  let done = false;
  const finish = () => { if (!done) { done = true; clearTimeout(timer); then(); } };
  const timer = setTimeout(finish, 1500 + text.length * 90); // some browsers never fire onend
  u.onend = finish;
  u.onerror = finish;
  speechSynthesis.speak(u);
}

/** After speaking a question, listen for the answer, but only if the buyer is using voice. */
const listenIfVoice = () => { if (state.voiceUsed && SR && !recognizer) listen(); };

// ---------------------------------------------------------------- request card
async function readRequest(text) {
  setHeard(text);
  setStatus('Reading your request…');
  try {
    state.draft = await api('/api/parse', { text });
    setStatus('');
    renderDraft();
    $('#request-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    const rb = requestReadback(state.draft);
    state.micMode = rb.ask ? 'confirm' : 'request';
    state.readback = rb;
    updateAskCopy();
    speakOut(rb.speak, listenIfVoice);
  } catch (err) {
    setStatus(err.message);
  }
}

function whenLabel(d) {
  if (!d.needed_by) return null;
  const dt = new Date(d.needed_by);
  const time = dt.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  const day = dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
  return `${d.needed_by_label ? d.needed_by_label + ', ' : ''}${day}, ${time}`;
}

function renderDraft() {
  const d = state.draft;
  const card = $('#request-card');
  card.hidden = false;
  // The card now shows what was heard; don't repeat it above.
  setHeard('');
  $('#type-box').open = false;
  $('#type-input').value = '';
  $('#job-cat').textContent = [d.category ? d.category.replace(/s$/, '') : 'Part', d.machine_context].filter(Boolean).join(' · ');
  $('#job-part').textContent = d.part_no || 'Part number missing';
  $('#job-desc').textContent = d.description || '';
  const set = (id, value, empty) => {
    const n = $(id);
    n.textContent = value ?? empty;
    n.classList.toggle('empty', value == null);
  };
  set('#v-brand', d.brand, 'Any brand');
  set('#v-qty', d.qty != null ? `${d.qty} pcs` : null, 'Not said');
  set('#v-when', whenLabel(d), 'Not said');
  set('#v-area', d.area, 'Not set');
  $('#v-brand').classList.remove('empty');
  $('#v-raw').textContent = d.raw_text;
  const missing = (d.missing || []).filter((k) => k !== 'needed_by');
  const m = $('#job-missing');
  m.hidden = missing.length === 0;
  m.textContent = missing.length ? `Add the ${missing.map((k) => ({ part_no: 'part number', qty: 'quantity' }[k] || k)).join(' and ')} before calling. Tap Edit.` : '';
  $('#call-btn').disabled = !d.part_no || state.requestId != null;
  $('#edit-btn').hidden = state.requestId != null;
}

function toLocalInput(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  const ist = new Date(dt.getTime() + 330 * 60000);
  return ist.toISOString().slice(0, 16);
}

function openEdit() {
  const f = $('#job-edit');
  const d = state.draft;
  f.part_no.value = d.part_no ?? '';
  f.brand.value = d.brand ?? '';
  f.qty.value = d.qty ?? '';
  f.needed_by.value = toLocalInput(d.needed_by);
  f.area.value = d.area ?? '';
  f.hidden = false;
  $('#job-view').hidden = true;
  $('#edit-btn').hidden = true;
  f.part_no.focus();
}

function closeEdit() {
  $('#job-edit').hidden = true;
  $('#job-view').hidden = false;
  $('#edit-btn').hidden = false;
}

function saveEdit(e) {
  e.preventDefault();
  const f = e.target;
  const d = state.draft;
  d.part_no = f.part_no.value.trim() || null;
  d.brand = f.brand.value.trim() || null;
  const q = Number.parseInt(f.qty.value, 10);
  d.qty = Number.isInteger(q) && q > 0 ? q : null;
  d.needed_by = f.needed_by.value ? `${f.needed_by.value}:00+05:30` : null;
  d.needed_by_label = null;
  d.area = f.area.value.trim() || null;
  d.missing = ['part_no', 'qty', 'needed_by'].filter((k) => d[k] == null);
  closeEdit();
  renderDraft();
}

async function callDealers() {
  const d = state.draft;
  const btn = $('#call-btn');
  btn.disabled = true;
  btn.textContent = 'Calling dealers…';
  try {
    const r = await api('/api/requests', {
      raw_text: d.raw_text, part_no: d.part_no, brand: d.brand, qty: d.qty, needed_by: d.needed_by, area: d.area,
    });
    state.requestId = r.id;
    state.micMode = 'calling';
    updateAskCopy();
    setMode(r.mode);
    history.replaceState(null, '', `#r=${r.id}`);
    renderDraft();
    openStream(r.id);
  } catch (err) {
    btn.disabled = false;
    btn.textContent = 'Call dealers';
    $('#job-missing').hidden = false;
    $('#job-missing').textContent = err.message;
  }
}

// ---------------------------------------------------------------- stream
function openStream(id) {
  state.source?.close();
  const src = new EventSource(`/api/requests/${id}/stream`);
  state.source = src;
  $('#results').hidden = false;
  $('#results').classList.remove('idle');
  $('#results-title').textContent = 'Dealers';
  const on = (type, fn) => src.addEventListener(type, (e) => fn(JSON.parse(e.data)));

  on('calls', (d) => {
    for (const c of d.calls) state.dealers.set(c.dealerId, { ...c, state: 'queued', lines: [], quote: null, mode: c.mode });
    renderDealers();
  });
  on('snapshot', (d) => {
    // After a server restart: rebuild cards from the last call per dealer, plus the ranking.
    for (const c of d.calls.filter((x) => x.purpose !== 'confirm')) {
      const quote = d.ranking?.ranked?.find((q) => q.dealer_id === c.dealer_id) ?? null;
      state.dealers.set(c.dealer_id, {
        callId: c.call_id, dealerId: c.dealer_id, dealerName: c.dealer_name, area: c.area, mode: c.mode,
        state: quote ? 'quoted' : c.status === 'completed' ? 'talked' : c.status, lines: [], quote,
      });
    }
    renderDealers();
    if (d.ranking?.ranked?.length) { state.ranking = d.ranking; renderRanking(); }
  });
  on('fallback', (d) => showBanner(`Live calling failed (${d.reason}). Showing simulated calls instead. Their quotes are not real.`));
  const forQuoteCall = (fn) => (d) => (d.purpose === 'confirm' ? onConfirmEvent(d) : fn(d));
  on('ringing', forQuoteCall((d) => patchDealer(d, { state: 'ringing' })));
  on('answered', forQuoteCall((d) => patchDealer(d, { state: 'talking' })));
  on('transcript', forQuoteCall((d) => {
    const c = state.dealers.get(d.dealerId);
    if (!c) return;
    c.lines.push({ speaker: d.speaker, text: d.text });
    patchDealer(d, { state: 'talking' });
  }));
  on('ended', (d) => {
    if (d.purpose === 'confirm') return onConfirmEvent({ ...d, ended: true });
    patchDealer(d, {
      state: d.outcome === 'completed' ? (d.quote ? 'quoted' : 'talked') : d.outcome,
      quote: d.quote ?? state.dealers.get(d.dealerId)?.quote ?? null,
      reason: d.reason,
      note: d.retrying ? `No answer. Trying again in ${d.retryInSeconds} s.` : null,
      busy: Boolean(d.retrying),
    });
  });
  on('retry', (d) => patchDealer(d, { state: 'queued', lines: [], note: 'Calling again (2nd try)', busy: true }));
  on('asking_again', (d) => patchDealer(d, {
    state: 'queued', lines: [], busy: true,
    note: d.fields?.length ? `Asking again about ${d.fields.map((f) => FIELD_LABEL[f] || f).join(', ')}` : 'Calling again',
  }));
  on('ranking', (d) => { state.ranking = d; renderRanking(); });
  on('done', () => {
    $('#call-btn').textContent = 'Dealers called';
    const n = [...state.dealers.values()].filter((c) => c.quote).length;
    $('#results-sub').textContent = `${n} of ${state.dealers.size} dealers quoted`;
  });
  on('confirming', (d) => { state.confirming = { ...d, state: 'dialling', lines: [] }; renderOrder(); });
  on('order', (d) => {
    state.order = d;
    state.micMode = 'off';
    setHeard('');
    renderOrder();
    renderRanking();
    updateAskCopy();
    speakOut(d.order?.status === 'confirmed'
      ? `${shortName(d.dealer?.dealerName)} ने ऑर्डर कन्फर्म कर दिया। व्हाट्सऐप पर पीओ भेज दीजिए।`
      : 'डीलर ने कॉल पर कन्फर्म नहीं किया। व्हाट्सऐप पर पीओ भेज कर पूछ लीजिए।');
  });
  src.onerror = () => { /* EventSource reconnects on its own and the server replays history. */ };
}

function patchDealer(d, patch) {
  const c = state.dealers.get(d.dealerId);
  if (!c) return;
  if (!('busy' in patch)) patch.busy = ['queued', 'ringing', 'talking'].includes(patch.state);
  // Keep "Calling again…" notes while it rings; drop them once the dealer answers.
  if (!('note' in patch)) patch.note = ['queued', 'ringing'].includes(patch.state) ? c.note : null;
  Object.assign(c, patch, { callId: d.callId ?? c.callId, mode: d.mode ?? c.mode });
  renderDealer(c);
  const talking = [...state.dealers.values()].filter((x) => ['queued', 'ringing', 'talking'].includes(x.state)).length;
  if (talking) $('#results-sub').textContent = `${talking} call${talking === 1 ? '' : 's'} in progress`;
}

function onConfirmEvent(d) {
  if (!state.confirming) state.confirming = { ...d, lines: [] };
  if (d.ended) state.confirming.state = d.outcome;
  else if (d.text) { state.confirming.lines.push({ speaker: d.speaker, text: d.text }); state.confirming.state = 'talking'; }
  else if (d.at && !state.confirming.lines.length) state.confirming.state = 'ringing';
  renderOrder();
}

// ---------------------------------------------------------------- dealer cards
const STATE_LABEL = { queued: 'Calling', ringing: 'Ringing', talking: 'Talking', quoted: 'Quoted', talked: 'No quote', no_answer: 'No answer', failed: 'Call failed', in_progress: 'Talking', completed: 'Quoted' };

// Called dealers come first in call order (that is the phone layout). On desktop every saved dealer
// has a card, held in roster order with CSS `order`, so a card turns live in place when its call starts.
function renderDealers() {
  const list = $('#dealers');
  const called = [...state.dealers.values()].map(dealerNode);
  const rest = state.roster.filter((d) => !state.dealers.has(d.id)).map(rosterNode);
  list.replaceChildren(...called, ...rest);
  updateProgress();
}

const rosterIndex = (id) => Math.max(0, state.roster.findIndex((d) => d.id === id));
const rosterOf = (id) => state.roster.find((d) => d.id === id);

function nameNode(name) {
  const n = String(name ?? '');
  const m = /^(.*?)(\s*\(Fictional\))$/.exec(n);
  return el('div', { class: 'dealer-name' }, m ? m[1] : n, m ? el('span', { class: 'fict' }, m[2]) : null);
}

function chipsNode(id) {
  const sp = rosterOf(id)?.specialties ?? [];
  return sp.length ? el('ul', { class: 'chips', 'aria-label': 'Sells' }, sp.map((x) => el('li', {}, x))) : null;
}

/** A saved dealer with no call on this request (desktop only). */
function rosterNode(d) {
  const st = state.requestId ? 'not_called' : d.online ? 'online' : 'ready';
  const label = { not_called: 'Not called', online: 'Online · console', ready: 'Ready' }[st];
  return el('li', { id: `dealer-${d.id}`, class: 'dealer roster-only', dataset: { state: st }, style: `--r:${rosterIndex(d.id)}` },
    el('div', { class: 'dealer-top' },
      el('div', {}, nameNode(d.name), el('div', { class: 'dealer-area' }, d.area || '')),
      el('span', { class: 'state' }, label),
    ),
    chipsNode(d.id),
  );
}

async function loadRoster() {
  try {
    const r = await api('/api/dealers');
    state.roster = r.dealers ?? [];
    renderDealers();
  } catch { /* the panel is a nicety; calls work without it */ }
}

/** Desktop progress line: "3 of 6 dealers answered". */
function updateProgress() {
  const box = $('#call-progress');
  const calls = [...state.dealers.values()];
  if (!calls.length) { box.hidden = true; return; }
  const answered = calls.filter((c) => c.quote || ['talking', 'quoted', 'talked', 'in_progress', 'completed'].includes(c.state)).length;
  const live = calls.some((c) => ['queued', 'ringing', 'talking'].includes(c.state));
  box.hidden = false;
  box.classList.toggle('live', live);
  $('#call-progress-text').textContent = `${answered} of ${calls.length} dealer${calls.length === 1 ? '' : 's'} answered${live ? '…' : ''}`;
  $('#call-progress-fill').style.width = `${Math.round((answered / calls.length) * 100)}%`;
}

function renderDealer(c) {
  const old = document.getElementById(`dealer-${c.dealerId}`);
  const node = dealerNode(c);
  if (old) old.replaceWith(node); else $('#dealers').append(node);
  updateProgress();
}

/** Why a quote isn't a full exact match, in the card's words. */
function cardReason(q) {
  if (!q) return null;
  if ((q.status ?? q.evidence?.status) === 'callback') return 'Busy, call back';
  if (q.spec_match === false) return q.spec_reason ?? q.evidence?.spec_reason ?? 'Different spec';
  if (q.partial ?? q.evidence?.partial) return state.draft?.qty ? `Only ${q.qty} of ${state.draft.qty}` : `Only ${q.qty} in stock`;
  return null;
}

function dealerNode(c) {
  const q = c.quote;
  const reason = cardReason(q);
  const mismatch = Boolean(reason);
  const lastLine = c.lines.at(-1);
  const lastDealer = c.lines.filter((l) => l.speaker !== 'agent').at(-1);
  const verify = q?.evidence?.verify ?? [];

  return el('li', { id: `dealer-${c.dealerId}`, class: `dealer${mismatch ? ' mismatch' : ''}`, dataset: { state: c.state }, style: `--r:${rosterIndex(c.dealerId)}` },
    el('div', { class: 'dealer-top' },
      el('div', {},
        nameNode(c.dealerName),
        el('div', { class: 'dealer-area' }, c.area || ''),
      ),
      el('span', { class: 'state' }, reason ?? (STATE_LABEL[c.state] || c.state)),
    ),
    c.state === 'talking' && lastLine
      ? el('p', { class: 'live-line' }, el('span', { class: 'who' }, lastLine.speaker === 'agent' ? 'Bhaav: ' : 'Dealer: '), lastLine.text)
      : null,
    c.state === 'talking' && lastDealer ? el('q', { class: 'last-said' }, lastDealer.text) : null,
    c.state === 'talking' && !lastDealer ? el('p', { class: 'last-said muted' }, 'Bhaav is asking…') : null,
    chipsNode(c.dealerId),
    q ? quoteSummary(q) : null,
    mismatch ? el('p', { class: 'mismatch-note' }, reasonNote(q, reason)) : null,
    verify.length
      ? el('ul', { class: 'flags', 'aria-label': 'Needs checking' },
          verify.map((v) => el('li', { class: 'flag' }, `Check ${FIELD_LABEL[v.field] || v.field}`, v.snippet ? ': ' : '', v.snippet ? el('q', {}, v.snippet) : null)))
      : null,
    c.note ? el('p', { class: 'muted' }, c.note) : null,
    c.state === 'no_answer' && !c.note ? el('p', { class: 'muted' }, 'Didn’t pick up, twice.') : null,
    c.state === 'failed' ? el('p', { class: 'muted' }, c.reason || 'The call could not be placed.') : null,
    canAskAgain(c) ? el('button', { type: 'button', class: 'btn btn-small', onclick: () => askAgain(c) }, 'Ask again') : null,
    c.lines.length && c.state !== 'talking'
      ? el('details', {}, el('summary', {}, 'Call transcript'),
          el('ol', { class: 'transcript' }, c.lines.map((l) => el('li', {}, el('span', { class: 'who' }, l.speaker === 'agent' ? 'Bhaav: ' : 'Dealer: '), l.text))))
      : null,
    (c.mode ?? state.mode) === 'simulated' ? el('span', { class: 'tag-sim' }, 'Simulated')
      : c.mode === 'live' && state.mode === 'simulated' ? el('span', { class: 'tag-sim tag-console' }, 'Dealer console') : null,
  );
}

function canAskAgain(c) {
  if (state.order || state.confirming || c.busy || !state.requestId) return false;
  if (['no_answer', 'failed', 'talked'].includes(c.state)) return true;
  const q = c.quote;
  return Boolean(q && (q.needs_verify || q.in_stock !== true || q.unit_price == null || q.eta_hours == null || q.gst_included == null));
}

async function askAgain(c) {
  try {
    await api(`/api/requests/${state.requestId}/dealers/${c.dealerId}/ask-again`, {});
    patchDealer(c, { state: 'queued', busy: true, note: 'Calling again' });
  } catch (err) {
    patchDealer(c, { note: err.message });
  }
}

function showBanner(text) {
  const b = $('#banner');
  b.textContent = text;
  b.hidden = false;
  setMode('simulated');
}

function reasonNote(q, reason) {
  if (reason === 'Busy, call back') return 'The dealer was busy and asked to be called back. Tap Ask again.';
  if (reason.startsWith('Only')) return `${reason} pieces in stock. The rest would need another dealer.`;
  if (reason === 'Different brand') {
    const s = q.evidence?.fields?.spec_match?.snippet;
    return `Offered ${q.brand ?? 'another brand'}, not ${state.draft?.brand ?? 'the brand you asked for'}${s ? `: “${s}”` : '.'}`;
  }
  return specNote(q);
}

function specNote(q) {
  const s = q.evidence?.fields?.spec_match?.snippet;
  return s ? `Offered a different part: “${s}”` : 'Offered a different part from the one you asked for.';
}

function quoteSummary(q) {
  if (cardReason(q) === 'Busy, call back') return null;
  if (q.in_stock === false) {
    return el('p', { class: 'quote-line' }, el('b', {}, 'Out of stock'), q.eta_hours != null ? el('span', {}, `Restock in ~${hours(q.eta_hours)}`) : null);
  }
  return el('p', { class: 'quote-line' },
    el('span', {}, el('b', {}, inr(q.unit_price)), ' / pc'),
    el('span', {}, q.gst_included === true ? 'GST incl.' : q.gst_included === false ? '+ GST' : 'GST ?'),
    el('span', {}, q.eta_hours != null ? `ETA ${hours(q.eta_hours)}` : 'ETA ?'),
    q.brand ? el('span', {}, q.brand) : null,
  );
}

// ---------------------------------------------------------------- ranking
function renderRanking() {
  const r = state.ranking;
  if (!r) return;
  $('#compare').hidden = false;
  const ordered = state.order != null;
  const rows = r.ranked.map((q) => {
    const top = r.topPick && q.dealer_id === r.topPick.dealer_id;
    const reason = q.reason ?? cardReason(q);
    const mismatch = q.spec_match === false || Boolean(reason?.startsWith('Only'));
    const why = reason ? el('span', { class: `why ${mismatch ? 'amber' : 'flag'}` }, reason)
        : !q.complete ? el('span', { class: 'why flag' }, `Missing ${['unit_price', 'eta_hours', 'gst_included'].filter((k) => q[k] == null).map((k) => FIELD_LABEL[k]).join(', ')}`)
          : q.needs_verify ? el('span', { class: 'why flag' }, 'Check details')
            : top ? el('span', { class: 'why good' }, 'Best match') : null;
    const canOrder = q.in_stock === true && q.unit_price != null && !ordered;
    const orderedHere = state.order?.order?.dealer_id === q.dealer_id;
    return el('tr', { class: [top ? 'top' : '', mismatch ? 'mismatch' : ''].join(' ').trim() || null },
      el('td', { class: 'rank' }, String(q.rank)),
      el('td', { class: 'c-dealer' }, top ? el('span', { class: 'best-badge' }, 'Best pick') : null, el('strong', {}, q.dealer_name), why),
      el('td', { class: 'num c-price' }, inr(q.unit_price)),
      el('td', { class: 'c-gst' }, q.gst_included === true ? 'Included' : q.gst_included === false ? '+18%' : '—'),
      el('td', { class: 'num c-landed landed' }, inr(q.landed_price)),
      el('td', { class: 'num c-eta' }, q.eta_hours != null ? hours(q.eta_hours) : '—'),
      el('td', { class: 'c-brand' }, q.brand || '—'),
      el('td', { class: 'c-meta' }, q.in_stock === false ? 'Out of stock' : [inr(q.unit_price) + '/pc', q.gst_included === true ? 'GST incl.' : q.gst_included === false ? '+18% GST' : 'GST ?', q.brand].filter(Boolean).join(', ')),
      el('td', { class: 'go' },
        orderedHere ? el('strong', {}, 'Ordered')
          : canOrder ? approveButton(q) : null),
    );
  });
  $('#ranks').replaceChildren(...rows);

  if (!ordered && r.ranked.length) {
    state.micMode = 'approve';
    const summary = rankingSummary(r);
    state.summary = summary;
    const name = shortName(r.topPick?.dealer_name ?? r.ranked[0].dealer_name);
    $('#approve-hint').textContent = r.topPick
      ? `Tap Order, or say “haan” to order from ${name}, or another dealer’s name (“… se le lo”).`
      : summary.text;
    const topId = r.topPick?.dealer_id ?? 'none';
    if (state.spokenTopPick !== topId) {
      state.spokenTopPick = topId;
      speakOut(summary.speak, () => { if (summary.ask) listenIfVoice(); });
    }
  } else {
    $('#approve-hint').textContent = '';
  }
  updateAskCopy();
}

const shortName = (n) => String(n).replace(/\s*\(Fictional\)$/, '').split(/\s+/).filter((w) => !/^(shree|shri|sri)$/i.test(w))[0];

function approveButton(q) {
  const b = el('button', { type: 'button', class: 'btn' }, 'Order');
  let armed = false;
  b.addEventListener('click', () => {
    if (!armed) {
      armed = true;
      b.textContent = `Confirm ${shortName(q.dealer_name)}`;
      b.classList.add('btn-primary');
      setTimeout(() => { if (armed && b.isConnected) { armed = false; b.textContent = 'Order'; b.classList.remove('btn-primary'); } }, 5000);
      return;
    }
    approve({ dealer_id: q.dealer_id });
  });
  return b;
}

async function approve(body) {
  try {
    const r = await api(`/api/requests/${state.requestId}/approve`, body);
    state.confirming = { dealerName: r.dealerName, state: 'dialling', lines: [] };
    state.micMode = 'off';
    renderOrder();
    renderRanking();
    renderDealers();
    $('#order').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    setStatus(err.body?.options ? `${err.message} Options: ${err.body.options.map(shortName).join(', ')}.` : err.message);
  }
}

function approveByVoice(text) {
  setHeard(text);
  $('#type-input').value = '';
  approve({ utterance: text });
}

// ---------------------------------------------------------------- order
function renderOrder() {
  const box = $('#order');
  const c = state.confirming;
  const o = state.order;
  if (!c && !o) { box.hidden = true; return; }
  box.hidden = false;
  const name = o?.dealer?.dealerName ?? c?.dealerName ?? '';
  const callState = { dialling: 'Calling', ringing: 'Ringing', talking: 'Confirming on call', completed: 'Confirmed on call', no_answer: 'Didn’t pick up', failed: 'Call failed' }[c?.state] ?? 'Calling';
  const confirmed = o?.order?.status === 'confirmed';
  const kids = [
    el('h2', {}, confirmed ? 'Order confirmed' : 'Placing order'),
    el('p', { class: 'status' }, `${name}: ${callState}`),
  ];
  const last = c?.lines?.at(-1);
  if (last && !o) kids.push(el('p', { class: 'live-line' }, el('span', { class: 'who' }, last.speaker === 'agent' ? 'Bhaav: ' : 'Dealer: '), last.text));
  if (o) {
    if (!confirmed) kids.push(el('p', { class: 'warn' }, 'The dealer didn’t confirm on the call. Send the PO on WhatsApp and follow up.'));
    kids.push(
      el('a', { class: 'btn btn-wa btn-wide', href: o.waLink, target: '_blank', rel: 'noopener' }, 'Send PO on WhatsApp'),
      el('details', {}, el('summary', {}, 'Purchase order text'), el('pre', {}, o.poText)),
    );
    if (state.mode === 'simulated') kids.push(el('p', { class: 'note' }, 'Simulated: demo dealer numbers aren’t real, so WhatsApp will open a chat that can’t be delivered.'));
  }
  box.replaceChildren(...kids);
  renderDone();
}

/** Desktop: the finished order, big, in the right column. */
function renderDone() {
  const box = $('#done');
  const o = state.order;
  document.body.classList.toggle('has-order', Boolean(o));
  if (!o) { box.hidden = true; return; }
  const confirmed = o.order?.status === 'confirmed';
  const q = state.ranking?.ranked?.find((x) => x.dealer_id === o.order?.dealer_id) ?? {};
  const d = state.draft ?? {};
  const name = String(o.dealer?.dealerName ?? '').replace(/\s*\(Fictional\)$/, '');
  const fact = (k, v) => el('div', {}, el('dt', {}, k), el('dd', {}, v ?? '—'));
  box.hidden = false;
  box.classList.toggle('unconfirmed', !confirmed);
  box.replaceChildren(...[
    el('p', { class: 'done-kicker' }, confirmed ? '✓ Order confirmed on call' : 'Order placed, not confirmed on call'),
    el('h2', {}, name),
    el('dl', { class: 'done-grid' },
      fact('Part', [q.brand ?? d.brand, d.part_no].filter(Boolean).join(' ') || null),
      fact('Quantity', d.qty != null ? `${d.qty} pcs` : null),
      fact('Landed total', q.landed_price != null ? inr(q.landed_price) : null),
      fact('ETA', q.eta_hours != null ? hours(q.eta_hours) : null),
    ),
    confirmed ? null : el('p', { class: 'warn' }, 'The dealer didn’t confirm on the call. Send the PO on WhatsApp and follow up.'),
    el('a', { class: 'btn btn-wa btn-wide btn-huge', href: o.waLink, target: '_blank', rel: 'noopener' }, 'Send PO on WhatsApp'),
    state.mode === 'simulated' ? el('p', { class: 'note' }, 'Simulated: demo dealer numbers aren’t real, so WhatsApp will open a chat that can’t be delivered.') : null,
  ].filter(Boolean));
}

// ---------------------------------------------------------------- page copy / mode
function updateSteps() {
  const step = state.order ? 4 : ['approve', 'off'].includes(state.micMode) ? 3 : state.micMode === 'calling' ? 2 : 1;
  document.querySelectorAll('.steps li').forEach((li) => {
    const n = Number(li.dataset.step);
    li.classList.toggle('now', n === step);
    li.classList.toggle('done', n < step);
    if (n === step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  });
}

function updateAskCopy() {
  updateSteps();
  const title = $('#ask-title');
  const hint = $('#ask-hint');
  const mic = $('#mic');
  const typeBox = $('#type-box');
  typeBox.hidden = ['off', 'calling'].includes(state.micMode);
  $('#type-submit').textContent = { approve: 'Order', confirm: 'Send' }[state.micMode] ?? 'Read request';
  $('#type-input').placeholder = state.micMode === 'approve'
    ? `haan, or: ${shortName(state.ranking?.topPick?.dealer_name ?? state.ranking?.ranked?.[0]?.dealer_name ?? 'Dealer')} se le lo`
    : state.micMode === 'confirm' ? 'haan, call karo'
      : 'Line 2 ki motor ka bearing gaya, SKF 6205 2RS chahiye, do piece, aaj hi';
  if (state.micMode === 'confirm') {
    title.textContent = 'Call karun?';
    hint.textContent = state.readback?.text ?? 'Say “haan, call karo”, or tap Call dealers.';
    mic.disabled = !SR;
  } else if (state.micMode === 'calling') {
    title.textContent = 'Dealers ko call kar rahe hain…';
    hint.textContent = 'Quotes appear below as dealers answer.';
    mic.disabled = true;
  } else if (state.micMode === 'approve') {
    const top = state.ranking?.topPick;
    title.textContent = top ? `${shortName(top.dealer_name)} se le lun?` : 'Kisse lena hai?';
    hint.textContent = state.summary?.text ?? 'Say the dealer’s name: “… se le lo”. Or tap Order in the table.';
    mic.disabled = !SR;
  } else if (state.micMode === 'off') {
    title.textContent = state.order ? 'Order ho gaya.' : 'Order lag raha hai…';
    hint.textContent = state.order ? 'Send the purchase order on WhatsApp below.' : 'Calling the dealer to confirm.';
    mic.disabled = true;
  } else {
    title.textContent = 'Kaunsa part chahiye?';
    hint.textContent = 'Press and speak. Hindi, Hinglish or English.';
    mic.disabled = !SR;
  }
}

function setMode(mode) {
  state.mode = mode;
  $('#sim-badge').hidden = mode !== 'simulated';
}

// ---------------------------------------------------------------- boot
async function boot() {
  $('#mic').addEventListener('click', listen);
  document.querySelectorAll('.lang button').forEach((b) => b.addEventListener('click', () => setLang(b.dataset.lang)));
  $('#type-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#type-input').value.trim();
    if (!text) return;
    handleSpeech(text);
  });
  $('#edit-btn').addEventListener('click', openEdit);
  $('#edit-cancel').addEventListener('click', closeEdit);
  $('#job-edit').addEventListener('submit', saveEdit);
  $('#call-btn').addEventListener('click', callDealers);

  if (!SR) {
    $('#mic').disabled = true;
    setStatus('Voice input needs Chrome or Edge. Type your request instead.');
    $('#type-box').open = true;
  }

  try {
    const h = await api('/api/health');
    setMode(h.simulated ? 'simulated' : 'live');
  } catch {
    setStatus('Can’t reach the Bhaav server.');
  }

  await loadRoster();
  const m = /#r=(\d+)/.exec(location.hash);
  if (m) {
    try {
      const r = await api(`/api/requests/${m[1]}`);
      state.requestId = r.request.id;
      state.draft = { ...r.request, missing: [] };
      renderDraft();
      openStream(r.request.id);
    } catch { history.replaceState(null, '', location.pathname); }
  }
  if (!state.requestId) $('#results-title').textContent = 'Your dealers · Peenya, Bengaluru';
  updateSteps();
  // Keep "Online · console" current until a request starts.
  const poll = setInterval(() => { if (state.requestId) clearInterval(poll); else loadRoster(); }, 5000);
}

boot();
