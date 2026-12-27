// The Gateways and Devices pages: a card for each one, its colour says how long ago it was heard.
// sort= in the URL: packets, devices, name or seen.

readView({ q: '', sort: 'packets' });

const isDevices = document.body.dataset.view === 'devices';

// There are no tabs here: the gateway chosen on another page does not count. The device filter
// has no effect on the gateways.
const scope = () => (isDevices ? scopeParams('') : view.group ? { group_name: view.group } : {});

const HOUR = 3600;
const DAY = 86400;
const stat = (label, value, level = '') => `
  <div class="mon-stat">
    <span class="mon-stat-label">${label}</span>
    <span class="mon-stat-value ${level}">${value}</span>
  </div>`;
const line = (style, text) => (text ? `<div class="${style}">${escapeHtml(text)}</div>` : '');

// What differs between the two pages. colors: by age in seconds, mixed between two lines.
const kind = isDevices ? {
  id: d => d.dev_eui ?? d.dev_addr,
  name: d => d.device_name || d.dev_addr,
  text: d => [d.dev_addr, d.dev_eui, d.device_name, d.operator],
  link: d => deviceLink(d, Boolean(d.dev_eui)),
  html: d => `
    ${line('mon-alias', kind.name(d))}
    ${d.device_name ? line('mon-id', d.dev_addr) : ''}
    ${line('mon-operator-badge', d.operator)}
    <div class="mon-age"></div>
    <div class="mon-stats">
      ${stat('Packets', formatNumber(d.packet_count))}
      ${stat('RSSI', `${d.avg_rssi.toFixed(0)} dBm`, levelClass(d.avg_rssi, -90, -105))}
      ${d.loss_percent > 0 ? stat('Loss', `${d.loss_percent.toFixed(0)}%`, d.loss_percent > 20 ? 'bad' : d.loss_percent > 5 ? 'medium' : 'good') : ''}
    </div>`,
  colors: [[0, [120, 230, 160]], [3 * HOUR, [220, 230, 77]], [6 * HOUR, [222, 0, 77]], [2 * DAY, [136, 136, 136]], [3 * DAY, [51, 51, 51]]],
} : {
  id: g => g.gateway_id,
  name: g => g.alias || g.name || g.gateway_id,
  text: g => [g.alias, g.name, g.gateway_id, g.group_name],
  link: g => linkTo('./', { gw: g.gateway_id }),
  html: g => `
    ${line('mon-alias', kind.name(g))}
    ${g.alias ? line('mon-name', g.name) : ''}
    ${line('mon-id', g.gateway_id)}
    ${line('mon-group', g.group_name)}
    <div class="mon-age"></div>
    <div class="mon-stats">
      ${stat('Packets', formatNumber(g.packet_count))}
      ${stat('Devices', formatNumber(g.unique_devices))}
      ${stat('Airtime', g.total_airtime_ms > 0 ? formatAirtime(g.total_airtime_ms) : '—')}
    </div>`,
  colors: [[0, [100, 130, 200]], [3 * HOUR, [200, 120, 127]], [2 * DAY, [159, 110, 135]], [3 * DAY, [53, 37, 45]]],
};

// ---- A card ----

const cards = new Map();      // those shown, by id

function newCard(id) {
  const el = document.createElement('a');
  el.className = 'mon-card';
  el.innerHTML = '<div class="mon-body"></div><div class="mon-flash"></div>';
  const card = { el, item: null, age: null, flash: null };
  cards.set(id, card);
  return card;
}

function describe(card) {
  card.el.href = kind.link(card.item);
  card.el.firstChild.innerHTML = kind.html(card.item);
  card.age = null;
  showAge(card);
}

function showAge(card) {
  const age = formatAge(card.item.last_seen, true);
  if (age === card.age) return;
  card.age = age;
  card.el.querySelector('.mon-age').textContent = age;
  const rgb = ageColor((Date.now() - new Date(card.item.last_seen)) / 1000);
  card.el.style.background = `linear-gradient(135deg, rgba(${rgb}, 0.12) 50%, rgba(${rgb}, 0.45))`;
}

function ageColor(age) {
  const next = kind.colors.findIndex(([at]) => at > age);
  if (next < 0) return [51, 51, 51];
  const [end, to] = kind.colors[next];
  const [start, from] = kind.colors[next - 1] ?? [age, to];
  return from.map((value, i) => Math.round(value + (to[i] - value) * (age - start) / (end - start)));
}

// A light at each packet; when another one comes while it fades, from its brightest
function flash(card) {
  const fading = card.flash?.playState === 'running';
  card.flash?.cancel();
  card.flash = card.el.lastChild.animate(
    fading ? { opacity: [1, 0] } : { opacity: [0, 1, 0], offset: [0, 0.05, 1] }, 3000);
}

// ---- The grid ----

let items = [];

const SORTS = {
  packets: (a, b) => b.packet_count - a.packet_count,
  devices: (a, b) => (b.unique_devices ?? 0) - (a.unique_devices ?? 0),
  name: (a, b) => kind.name(a).localeCompare(kind.name(b)),
  seen: (a, b) => new Date(b.last_seen) - new Date(a.last_seen),
};

function showCards() {
  // 'a b|c': a and b, or c
  const searches = view.q.toLowerCase().split('|').map(part => part.split(/\s+/).filter(Boolean)).filter(words => words.length > 0);
  const found = item => {
    const text = kind.text(item).join(' ').toLowerCase();
    return searches.length === 0 || searches.some(words => words.every(word => text.includes(word)));
  };
  const all = items.filter(item => (isDevices || inGroup(item)) && found(item)).sort(SORTS[view.sort] ?? SORTS.seen);
  const shown = all.slice(0, MAX_SHOWN);

  const ids = new Set(shown.map(kind.id));
  for (const [id, { el }] of cards) {
    if (ids.has(id)) continue;
    el.remove();
    cards.delete(id);
  }
  const grid = document.getElementById('monitoring-grid');
  shown.forEach((item, i) => {
    const card = cards.get(kind.id(item)) ?? newCard(kind.id(item));
    card.item = item;
    describe(card);
    // Only the cards out of their place move
    if (grid.children[i] !== card.el) grid.insertBefore(card.el, grid.children[i] ?? null);
  });
  showNote(cards.size > 0 ? moreText(all.length) : 'No results');
}

// Under the cards, or in their place
function showNote(text) {
  const note = document.getElementById('monitoring-note');
  note.textContent = text;
  note.classList.toggle('hidden', !text);
}

// ---- Loading, then live ----

function show(answer) {
  // The live packets may have said more since: last_seen is written once a minute
  for (const item of answer) {
    const seen = cards.get(kind.id(item))?.item.last_seen;
    if (seen && new Date(seen) > new Date(item.last_seen)) item.last_seen = seen;
  }
  items = answer;
  showCards();
}

function reload() {
  const failed = () => { if (cards.size === 0) showNote('Failed to load'); };
  // For the groups too
  load('gateways', [['gateways', { hours: view.hours }]], answer => {
    gateways = answer.gateways;
    showGroups();
    if (!isDevices) show(gateways);
  }, failed);
  if (isDevices) load('devices', [['devices', { hours: view.hours, ...scope(), limit: ALL }]], ({ devices }) => show(devices), failed);
}

function onPacket(packet) {
  if (isDevices && packet.type !== 'data' && packet.type !== 'join_request') return;
  const card = isDevices ? cards.get(packet.dev_eui) ?? cards.get(packet.dev_addr) : cards.get(packet.gateway_id);
  if (!card) return;
  card.item.last_seen = Date.now();
  card.item.packet_count++;
  if (isDevices) card.item.avg_rssi = packet.rssi;
  describe(card);
  flash(card);
}

const socket = liveSocket(onPacket, reload);

function changed() {
  reload();
  socket.listen(scope());
}

initTimeButtons(reload);
initModeSelect(changed);
initGroupSelect(changed);
initSearch('search-input', 'q', showCards);
initReset(changed);
showControls();

loadConfig().then(() => {
  changed();
  keepFresh(reload);
  setInterval(() => cards.forEach(showAge), 1000);
});
