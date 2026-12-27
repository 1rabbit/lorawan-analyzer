// The list of packets, on the Packets page and on a device's page

const PACKET_TYPES = {
  up: { type: 'data', label: 'UP', title: 'Uplinks', name: 'Uplink' },
  join: { type: 'join_request', label: 'JOIN', title: 'Join Requests', name: 'Join' },
  down: { type: 'downlink', label: 'DOWN', title: 'Downlinks', name: 'Downlink' },
  ack: { type: 'tx_ack', label: 'ACK', title: 'TX Acknowledgements', name: 'Ack' },
};
const typeKey = packet => Object.keys(PACKET_TYPES).find(key => PACKET_TYPES[key].type === packet.type);

// The class of the column (its width is in style.css), its title, its title in ChirpStack mode
const FEED_COLUMNS = [
  ['time', 'Time'],
  ['type', 'Type'],
  ['operator', 'Operator', 'Application'],
  ['addr', 'Addr / DevEUI', 'Device Name'],
  ['fcnt', 'FCnt / JoinEUI / DLID', 'DevEUI'],
  ['fport', 'FPort'],
  ['dr', 'DR'],
  ['freq', 'Freq'],
  ['rssi', 'RSSI'],
  ['snr', 'SNR'],
  ['size', 'Size'],
  ['airtime', 'Airtime'],
  ['gw', 'Gateway', 'GW ID'],
  ['gw', 'Name', 'GW Name'],
];

const FEED_DAY = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' });
const FEED_TIME = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

// A packet of the database, as the live socket gives them
function storedPacket(row) {
  return {
    ...row,
    timestamp: Date.parse(row.timestamp),
    type: row.packet_type ?? 'data',
    source: row.packet_type ? undefined : 'chirpstack',     // only its uplinks are kept
    data_rate: row.spreading_factor && `SF${row.spreading_factor}BW${row.bandwidth / 1000}`,
    frequency: row.frequency / 1_000_000,
    airtime_ms: row.airtime_us / 1000,
    // An answer of a gateway: the name of its status, whose code is in f_port
    ...(row.packet_type === 'tx_ack' && { tx_status: row.operator, f_port: null }),
  };
}

// ofDevice: the page is about one device, its packets do not name it; a bar of its own filters
// them (the types are remembered in this browser). Otherwise the page filters, and countEl
// shows how many packets there are.
function createPacketFeed(container, { ofDevice = false, countEl = null } = {}) {
  const MAX_PACKETS = 500;
  const DRAW_INTERVAL_MS = 250;
  const STORED_TYPES = 'device_lorawanTypeFilter';

  let packets = [];           // the last ones first
  let waiting = [];           // arrived, not drawn yet
  let columns = [];
  let lastDraw = 0;
  let timer = null;
  let search = '';
  const types = { up: true, join: true, down: true, ack: true };

  if (ofDevice) container.append(filterBar());
  container.insertAdjacentHTML('beforeend', `
    <div class="bg-white/5 border-b border-white/10 px-2 py-1 flex-shrink-0">
      <div class="live-header font-mono text-xs text-white/40"></div>
    </div>
    <div class="flex-1 overflow-y-auto p-2 space-y-0.5 font-mono text-xs"></div>`);
  const list = container.lastElementChild;
  const header = list.previousElementSibling.firstElementChild;

  // ---- What the list shows ----

  // From the database: they take the place of the list, but for what came since by the socket
  function show(rows) {
    const key = p => `${p.timestamp} ${p.type} ${p.gateway_id || p.dev_eui} ${p.f_cnt}`;
    const stored = rows.map(storedPacket);
    const known = new Set(stored.map(key));
    const newer = [...waiting, ...packets].filter(p => p.timestamp >= (stored[0]?.timestamp ?? 0) && !known.has(key(p)));
    waiting = [];
    packets = [...newer, ...stored].slice(0, MAX_PACKETS);
    drawAll();
  }

  function clear() {
    packets = [];
    waiting = [];
    drawAll();
  }

  // Drawn at most four times a second, and not at all while the tab is hidden or the list
  // scrolled: when it comes back
  function add(packet) {
    waiting.unshift(packet);
    if (waiting.length > MAX_PACKETS) waiting.pop();
    requestDraw();
  }

  function requestDraw() {
    timer ??= setTimeout(() => {
      timer = null;
      drawWaiting();
    }, Math.max(0, DRAW_INTERVAL_MS - (performance.now() - lastDraw)));
  }

  function drawWaiting() {
    if (waiting.length === 0 || document.hidden || list.scrollTop > 10) return;
    lastDraw = performance.now();
    if (packets.length === 0) list.replaceChildren();
    list.insertAdjacentHTML('afterbegin', waiting.map(row).join(''));
    packets = [...waiting, ...packets].slice(0, MAX_PACKETS);
    waiting = [];
    while (list.childElementCount > MAX_PACKETS) list.lastElementChild.remove();
    list.scrollTop = 0;
    showCount(packets.length);
  }

  document.addEventListener('visibilitychange', drawWaiting);
  list.addEventListener('scroll', drawWaiting);

  function drawAll() {
    const shown = packets.filter(matcher());
    list.innerHTML = shown.map(row).join('')
      || '<div class="text-gray-500 p-4 text-center">Waiting for packets...</div>';
    list.scrollTop = 0;
    showCount(shown.length);
  }

  function showCount(count) {
    if (countEl) countEl.textContent = count;
  }

  // The columns depend on the choices of the page
  function showColumns() {
    const absent = [...(ofDevice ? ['operator', 'addr'] : []), ...(!ofDevice && view.gw ? ['gw'] : [])];
    const chirpstack = !ofDevice && view.mode === 'chirpstack';
    columns = FEED_COLUMNS.map((_, i) => i).filter(i => !absent.includes(FEED_COLUMNS[i][0]));
    header.innerHTML = columns.map(i => {
      const [name, title, chirpstackTitle = title] = FEED_COLUMNS[i];
      return `<span class="${name}">${chirpstack ? chirpstackTitle : title}</span>`;
    }).join('');
  }

  // ---- A packet ----

  function row(p) {
    const chirpstack = p.source === 'chirpstack' && !ofDevice;
    const isJoin = p.type === 'join_request';
    const isAck = p.type === 'tx_ack';
    const received = p.type === 'data' || isJoin;
    const mine = p.type === 'data' && !chirpstack && isMyDevice(p.dev_addr);
    const key = typeKey(p);
    const confirmed = isJoin || isAck || p.confirmed == null ? '' : p.confirmed ? ' Confirmed' : ' Unconfirmed';
    const operator = isAck
      ? ['OK', 'ACK'].includes(p.tx_status) ? 'class="operator good"' : 'class="operator bad"'
      : `class="operator" style="color: ${escapeHtml(operatorColor(p.operator))}"`;
    const device = chirpstack ? p.device_name || p.dev_eui || p.dev_addr : isJoin ? p.dev_eui : p.dev_addr;
    const relay = p.border_gateway_id ? `<span style="opacity:0.5">→${escapeHtml(p.border_gateway_id)}</span>` : '';
    const text = value => escapeHtml(value ?? '-');

    const cells = [
      `class="time">${FEED_DAY.format(p.timestamp)} ${FEED_TIME.format(p.timestamp)}`,
      `class="type ${key}">${PACKET_TYPES[key].name}${confirmed}`,
      `${operator}>${text(isAck ? p.tx_status : p.operator)}`,
      `class="addr ${isJoin ? 'join' : mine ? 'mine' : ''}" title="${chirpstack ? escapeHtml(p.dev_eui) : ''}">${text(device)}`,
      chirpstack ? `class="fcnt eui">${text(p.dev_eui)}`
        : `class="fcnt ${isJoin ? 'join-eui' : ''}">${text(isJoin ? p.join_eui : p.f_cnt)}`,
      `class="fport">${text(p.f_port)}`,
      `class="dr">${isAck || !p.data_rate || p.data_rate === 'Unknown' ? '-' : p.data_rate}`,
      `class="freq">${!isAck && p.frequency ? p.frequency.toFixed(1) : '-'}`,
      received ? `class="rssi ${levelClass(p.rssi, -70, -100)}">${p.rssi} dBm` : 'class="rssi">-',
      received ? `class="snr ${levelClass(p.snr, 7, 0)}">${p.snr.toFixed(1)} dB` : 'class="snr">-',
      `class="size">${isAck || isJoin ? '-' : `${p.payload_size}B`}`,
      `class="airtime">${!isAck && p.airtime_ms ? packetAirtime(p.airtime_ms) : '-'}`,
      `class="gw">${text(p.gateway_id || null)}${relay}`,
      `class="gw">${text(p.gateway_name)}`,
    ];
    const link = ofDevice || isJoin ? '' : deviceLink(p, p.source === 'chirpstack');
    return `<a class="live-entry ${p.type} ${mine ? 'my-device' : ''}" ${hrefHtml(link)}>${
      columns.map(i => `<span ${cells[i]}</span>`).join('')}</a>`;
  }

  const packetAirtime = ms => (ms < 1000 ? `${ms.toFixed(1)}ms` : `${(ms / 1000).toFixed(2)}s`);

  // ---- The bar of a device's page ----

  function filterBar() {
    try {
      Object.assign(types, JSON.parse(localStorage.getItem(STORED_TYPES)));
    } catch { /* nothing kept */ }

    const bar = document.createElement('div');
    bar.className = 'flex items-center gap-2 px-2 py-1 bg-white/5 border-b border-white/10 flex-shrink-0';
    bar.innerHTML = `
      <div class="flex items-center gap-2 text-xs text-white/60">
        <span class="w-2 h-2 bg-green-500 rounded-full animate-pulse"></span><span>0</span> packets
      </div>
      <input type="text" placeholder="Search..." class="bg-white/10 border border-white/20 rounded px-2 py-1 text-xs text-white placeholder-white/40 w-32 focus:outline-none focus:border-white/40">
      <div class="flex-1"></div>
      <div class="flex items-center gap-1">${['up', 'down', 'ack'].map(key => `
        <button class="toggle-btn px-2 py-1 rounded text-xs ${types[key] ? 'active' : ''}" data-type="${key}" title="${PACKET_TYPES[key].title}">${PACKET_TYPES[key].label}</button>`).join('')}
      </div>`;
    countEl = bar.querySelector('span + span');
    bar.querySelector('input').addEventListener('input', e => {
      search = e.target.value.trim().toLowerCase();
      drawAll();
    });
    bar.addEventListener('click', e => {
      const { type } = e.target.dataset;
      if (!type) return;
      types[type] = !types[type];
      e.target.classList.toggle('active', types[type]);
      try {
        localStorage.setItem(STORED_TYPES, JSON.stringify(types));
      } catch { /* not kept */ }
      drawAll();
    });
    return bar;
  }

  function matcher() {
    if (!ofDevice) return () => true;
    const text = p => [p.dev_addr, p.dev_eui, p.join_eui, p.operator, p.gateway_id, p.gateway_name, p.tx_status,
      p.f_cnt, p.data_rate, p.frequency.toFixed(1)].filter(Boolean).join(' ').toLowerCase();
    return p => types[typeKey(p)] && (!search || text(p).includes(search));
  }

  showColumns();
  clear();
  return { show, add, clear, showColumns };
}
