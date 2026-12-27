// Shared by every page: the server, the choices kept in the URL, the controls of the header,
// the tabs of the gateways, the live socket, and how things are written.

// ---- The server ----

const BASE_PATH = location.pathname.replace(/\/[^/]*$/, '');

async function api(path, params = {}, signal = undefined) {
  const query = String(new URLSearchParams(params));
  const res = await fetch(`${BASE_PATH}/api/${path}${query && `?${query}`}`, { signal });
  if (res.status === 401) goToLogin();
  const answer = await res.json();
  if (!res.ok) throw Object.assign(new Error(answer.error ?? res.statusText), { status: res.status });
  return answer;
}

// Loads a part of the page: requests is a list of [path, params], their answers go to show().
// A new load of the same part cancels the one still running: late, its answer would replace a
// newer one.
const loading = new Map();

async function load(part, requests, show, failed) {
  loading.get(part)?.abort();
  const controller = new AbortController();
  loading.set(part, controller);
  const { signal } = controller;
  try {
    const answers = await Promise.all(requests.map(([path, params]) => api(path, params, signal)));
    if (!signal.aborted) show(...answers);
  } catch (err) {
    if (signal.aborted) return;
    console.error(`Failed to load ${part}:`, err);
    failed?.(err);
  }
}

// Every 30 seconds while the tab is shown; back on it after a longer time, at once
const REFRESH_MS = 30_000;

function keepFresh(refresh) {
  let last = Date.now();
  const run = () => { last = Date.now(); refresh(); };
  setInterval(() => { if (!document.hidden) run(); }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - last > REFRESH_MS) run();
  });
}

// ---- Login (only when the server has AUTH_USERS) ----

// The session is over: to the login page, which comes back here
function goToLogin() {
  const here = location.pathname.replace(/^.*\//, '') + location.search;
  location.href = 'login' + (here ? '?next=' + encodeURIComponent(here) : '');
}

// Also called when the live socket closes: it does not say that the session is over
const checkSession = () => api('session').then(({ user }) => user || null, () => null);

// Log out, at the end of the header (an icon: the header has no room to spare)
checkSession().then(user => {
  const header = document.querySelector('header > div > div:last-child');
  if (!user || !header) return;
  const button = document.createElement('button');
  button.className = 'toggle-btn px-2 py-1 rounded text-xs text-white/40';
  button.title = `Log out (${user})`;
  button.setAttribute('aria-label', 'Log out');
  button.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>';
  button.addEventListener('click', async () => {
    await fetch('logout', { method: 'POST' });
    location.href = 'login';
  });
  header.appendChild(button);
});

// ---- What config.toml says ----

let myPrefixes = [];        // 'HEX/bits', of the operators marked known_devices
let myRanges = [];
let operatorColors = {};

function loadConfig() {
  return load('config', [['config/my-devices'], ['config/operator-colors']], ({ ranges }, colors) => {
    myPrefixes = ranges.map(range => range.prefix);
    myRanges = myPrefixes.map(text => {
      const [hex, bits = '32'] = text.split('/');
      const mask = bits === '0' ? 0 : (0xFFFFFFFF << (32 - bits)) >>> 0;
      return { mask, prefix: (parseInt(hex, 16) & mask) >>> 0 };
    });
    operatorColors = colors;
  });
}

const isMyDevice = devAddr =>
  !!devAddr && myRanges.some(({ mask, prefix }) => ((parseInt(devAddr, 16) & mask) >>> 0) === prefix);

const operatorColor = operator =>
  operatorColors[operator] ?? (operator === 'Unknown' ? 'rgba(255, 255, 255, 0.4)' : 'rgba(255, 255, 255, 0.85)');
const applicationColor = application => operatorColors[application] ?? '#22c55e';

// ---- The choices of the page ----

// They live in its URL, which the links to the other pages carry along. Those at their default
// value are left out of it.
const defaults = { hours: 24, gw: '', group: '', mode: 'all' };
const view = {};

// Once, by each page, with the choices of its own
function readView(own = {}) {
  Object.assign(defaults, own);
  const params = new URLSearchParams(location.search);
  for (const [name, value] of Object.entries(defaults)) {
    const text = params.get(name);
    view[name] = text === null ? value : typeof value === 'number' ? parseInt(text, 10) || value : text;
  }
  updateNavLinks();
}

function saveView() {
  const params = new URLSearchParams(location.search);
  for (const [name, value] of Object.entries(defaults)) {
    if (view[name] === value) params.delete(name); else params.set(name, view[name]);
  }
  const query = String(params);
  history.replaceState(null, '', `${location.pathname}${query && `?${query}`}`);
  updateNavLinks();
}

// A page with the same choices; the device belongs to its own page only
function linkTo(page, more = {}) {
  const params = new URLSearchParams(location.search);
  for (const name of ['addr', 'eui', 'gateway']) params.delete(name);
  for (const [name, value] of Object.entries(more)) params.set(name, value);
  const query = String(params);
  return `${page}${query && `?${query}`}`;
}

function updateNavLinks() {
  document.querySelectorAll('nav a, a.back').forEach(a => { a.href = linkTo(a.href.split('?')[0]); });
}

// The page of a device: ChirpStack's ones by DevEUI, the others by DevAddr. '' for a device
// known by its join requests only.
function deviceLink({ dev_eui, dev_addr }, chirpstack = view.mode === 'chirpstack') {
  const id = chirpstack && dev_eui ? { eui: dev_eui } : dev_addr ? { addr: dev_addr } : null;
  return id ? linkTo('device.html', id) : '';
}

// The traffic the page is about, as parameters of the API
function scopeParams(gatewayId = view.gw) {
  return {
    ...(gatewayId ? { gateway_id: gatewayId } : view.group && { group_name: view.group }),
    ...(view.mode === 'chirpstack' ? { source: 'chirpstack' }
      : view.mode !== 'all' && { filter_mode: view.mode, prefixes: myPrefixes.join(',') }),
  };
}

// ---- The controls of the header ----

// Each one shows the current choice when showControls() is called
const controls = [];
const showControls = () => controls.forEach(show => show());

function initTimeButtons(onChange) {
  const buttons = document.querySelectorAll('.time-btn');
  const show = () => buttons.forEach(b => b.classList.toggle('active', Number(b.dataset.hours) === view.hours));
  controls.push(show);
  buttons.forEach(b => b.addEventListener('click', () => {
    view.hours = Number(b.dataset.hours);
    show();
    saveView();
    onChange();
  }));
}

function initModeSelect(onChange) {
  const select = document.getElementById('device-filter-mode');
  controls.push(() => { select.value = view.mode; });
  select.addEventListener('change', () => {
    view.mode = select.value;
    saveView();
    onChange();
  });
}

// A search box, and beside it the button that clears it. name: its place in the URL.
function initSearch(id, name, onChange, delay = 0) {
  const input = document.getElementById(id);
  const clear = input.nextElementSibling;
  let timer = null;
  const showClear = () => clear.classList.toggle('hidden', !input.value);
  controls.push(() => {
    clearTimeout(timer);
    input.value = view[name];
    showClear();
  });
  const changed = wait => {
    showClear();
    clearTimeout(timer);
    timer = setTimeout(() => {
      view[name] = input.value.trim();
      saveView();
      onChange();
    }, wait);
  };
  input.addEventListener('input', () => changed(delay));
  clear.addEventListener('click', () => {
    input.value = '';
    changed(0);
  });
}

// 'a b|c': a and b, or c. Gives the test of the texts of an item; an empty search finds everything.
function finder(search) {
  const choices = search.toLowerCase().split('|').map(part => part.split(/\s+/).filter(Boolean)).filter(words => words.length > 0);
  return texts => {
    const text = texts.join(' ').toLowerCase();
    return choices.length === 0 || choices.some(words => words.every(word => text.includes(word)));
  };
}

// The two ends of the RSSI range; at the ends of the scale there is no limit
const RSSI_RANGE = { rssi_min: -140, rssi_max: -30 };

function initRssiRange(onChange) {
  const min = document.getElementById('rssi-min');
  const max = document.getElementById('rssi-max');
  const label = document.getElementById('rssi-range-label');
  const show = () => {
    min.value = view.rssi_min;
    max.value = view.rssi_max;
    const { rssi_min: from, rssi_max: to } = rssiParams();
    label.textContent = from && to ? `${from}..${to}` : from ? `> ${from}` : to ? `< ${to}` : 'off';
  };
  controls.push(show);
  min.addEventListener('input', () => { view.rssi_min = Math.min(min.value, view.rssi_max); show(); });
  max.addEventListener('input', () => { view.rssi_max = Math.max(max.value, view.rssi_min); show(); });
  for (const end of [min, max]) end.addEventListener('change', () => { saveView(); onChange(); });
}

function rssiParams() {
  return {
    ...(view.rssi_min > RSSI_RANGE.rssi_min && { rssi_min: view.rssi_min }),
    ...(view.rssi_max < RSSI_RANGE.rssi_max && { rssi_max: view.rssi_max }),
  };
}

function initReset(onChange) {
  document.getElementById('reset-filters').addEventListener('click', () => {
    Object.assign(view, defaults);
    showControls();
    saveView();
    onChange();
  });
}

// ---- The gateways: their groups and their tabs ----

const NO_GROUP = '__none__';
let gateways = [];

const inGroup = gateway => !view.group || (gateway.group_name || NO_GROUP) === view.group;
const gatewayTexts = g => [g.alias, g.name, g.gateway_id, g.group_name];     // what a search looks at
const selectedGateway = () => gateways.find(g => g.gateway_id === view.gw);

// In ChirpStack mode: those that heard its devices, with the packets of these devices. The
// selected one always stays in the list.
function loadGateways(hours, show, failed) {
  const requests = [['gateways', { hours, ...(view.gw && { gateway_id: view.gw }) }]];
  if (view.mode === 'chirpstack') requests.push(['cs-gateway-ids', { hours }]);
  return load('gateways', requests, (all, chirpstack) => {
    gateways = all.gateways;
    if (chirpstack) {
      const packets = new Map(chirpstack.gateways.map(g => [g.gateway_id, g.packet_count]));
      gateways = gateways.filter(g => packets.has(g.gateway_id) || g.gateway_id === view.gw)
        .map(g => ({ ...g, packet_count: packets.get(g.gateway_id) ?? 0 }));
    }
    showGroups();
    show();
  }, failed);
}

function initGroupSelect(onChange) {
  const select = document.getElementById('group-filter');
  controls.push(showGroups);
  select.addEventListener('change', () => {
    view.group = select.value;
    // A gateway of another group would keep the page to itself
    if (view.gw && !inGroup(selectedGateway() ?? {})) view.gw = '';
    saveView();
    onChange();
  });
}

let shownGroups = null;

function showGroups() {
  const select = document.getElementById('group-filter');
  const names = new Set([...gateways.map(g => g.group_name || NO_GROUP), view.group || NO_GROUP]);
  const none = names.delete(NO_GROUP) && (view.group === NO_GROUP || gateways.some(g => !g.group_name));
  const options = [['', 'All Groups'], ...[...names].sort().map(name => [name, name]), ...(none ? [[NO_GROUP, 'No Group']] : [])];
  const html = options.map(([value, text]) => `<option value="${escapeHtml(value)}">${escapeHtml(text)}</option>`).join('');
  // Written again only when it changes: the list may be open
  if (html !== shownGroups) select.innerHTML = shownGroups = html;
  select.value = view.group;
}

// The tabs; onChange: another gateway was chosen
function initGatewayTabs(onChange) {
  const selector = document.querySelector('.gateway-selector');
  const scroller = selector.querySelector('.gateway-tabs-scroll');
  const expand = on => selector.classList.toggle('expanded', on);

  scroller.addEventListener('click', e => {
    const tab = e.target.closest('.gateway-tab');
    if (!tab) return;
    expand(false);
    selectGateway(tab.dataset.gateway, onChange);
  });
  document.getElementById('gateway-expand-btn').addEventListener('click', () => expand());
  document.getElementById('gateway-scroll-left').addEventListener('click', () => scroller.scrollBy({ left: -600, behavior: 'smooth' }));
  document.getElementById('gateway-scroll-right').addEventListener('click', () => scroller.scrollBy({ left: 600, behavior: 'smooth' }));
  document.addEventListener('click', e => { if (!selector.contains(e.target)) expand(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') expand(false); });
}

function selectGateway(gatewayId, onChange) {
  view.gw = gatewayId;
  saveView();
  onChange();
}

// search: only those it finds. The selected one always stays.
function showGatewayTabs(search = '') {
  const found = finder(search);
  document.getElementById('gateway-tabs').innerHTML = gateways.filter(g => (inGroup(g) && found(gatewayTexts(g))) || g.gateway_id === view.gw).map(g => {
    const id = escapeHtml(g.gateway_id);
    const name = escapeHtml(g.name);
    return `<button class="gateway-tab px-3 py-1 rounded text-xs" data-gateway="${id}" title="${name ? `${name} (${id})` : id}">${name || id}<span class="text-gray-500 ml-1">${formatNumber(g.packet_count)}</span></button>`;
  }).join('');
  document.querySelectorAll('.gateway-tab').forEach(tab => tab.classList.toggle('active', tab.dataset.gateway === view.gw));
  document.getElementById('gateway-expand-btn').classList.toggle('hidden', gateways.length === 0);
}

// ---- The live socket ----

// Gives each packet to onPacket. Cut, it comes back by itself 5 seconds later, then calls
// onBack: the packets sent in between were missed.
function liveSocket(onPacket, onBack) {
  let socket = null;
  let query = '';
  let timer = null;
  let cut = false;

  function connect() {
    clearTimeout(timer);
    const previous = socket;
    const current = socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}${BASE_PATH}/api/live?${query}`);
    previous?.close();
    current.onopen = () => {
      if (cut) onBack();
      cut = false;
    };
    current.onmessage = e => { if (current === socket) onPacket(JSON.parse(e.data)); };
    current.onclose = () => {
      if (current !== socket) return;     // replaced
      cut = true;
      checkSession();
      timer = setTimeout(connect, 5000);
    };
  }

  // With the same parameters as the API
  return { listen(params) { query = String(new URLSearchParams(params)); connect(); } };
}

// ---- How things are written ----

const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const hrefHtml = url => (url ? `href="${escapeHtml(url)}"` : '');

// A list shows its first ones only; the search goes through all of them
const ALL = 10_000;           // the most the server gives
const MAX_SHOWN = 500;
const moreText = count => (count > MAX_SHOWN ? `${count - MAX_SHOWN} more: search to find them` : '');

const emptyHtml = text => `<div class="text-gray-500 text-sm text-center py-4">${text}</div>`;
const FAILED_HTML = '<div class="text-red-500 text-sm">Failed to load</div>';

function formatNumber(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatAirtime(ms) {
  if (ms >= 3_600_000) return `${(ms / 3_600_000).toFixed(1)}h`;
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(1)}m`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${ms.toFixed(0)}ms`;
}

function formatInterval(seconds) {
  if (seconds < 60) return `${seconds.toFixed(0)}s`;
  if (seconds < 3600) return `${(seconds / 60).toFixed(1)}m`;
  return `${(seconds / 3600).toFixed(1)}h`;
}

// How long ago: '5h', or '5h 12m' in detail
function formatAge(time, detailed = false) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(time)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  const [unit, size, below, part] = seconds < 86400 ? ['h', 3600, 'm', 60] : ['d', 86400, 'h', 3600];
  return `${Math.floor(seconds / size)}${unit}${detailed ? ` ${Math.floor(seconds % size / part)}${below}` : ''}`;
}

const formatDay = (time, timeZone) => new Date(time).toLocaleDateString([], { month: 'short', day: 'numeric', timeZone });
const formatTime = time => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// None for a device that only sends in FSK
const formatSfRange = ({ min_sf, max_sf }) => (!min_sf ? '—' : min_sf === max_sf ? `SF${min_sf}` : `SF${min_sf}-${max_sf}`);

// The colour of a figure, green from the first level, yellow from the second one
const levelClass = (value, good, medium) => (value >= good ? 'good' : value >= medium ? 'medium' : 'bad');
const rssiClass = dbm => levelClass(dbm, -100, -115);
const snrClass = average => levelClass(average, 5, 0);
const lossClass = percent => (percent < 1 ? 'good' : percent < 5 ? 'medium' : 'bad');

// A figure at the top of the page, with the colour of its level if it has one
function setStat(id, text, level = '') {
  document.getElementById(id).innerHTML = `<span class="${level}">${text}</span>`;
}

// The duty cycle of a device in a European sub-band: red over the limit, yellow from half of it
const formatDuty = percent => (percent > 0 && percent < 0.01 ? '<0.01%' : `${percent.toFixed(2)}%`);
const dutyClass = row => (row.over_limit ? 'duty-high' : row.peak_percent >= row.limit_percent / 2 ? 'duty-medium' : 'duty-low');
