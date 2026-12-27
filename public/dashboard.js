// The dashboard: all the gateways, a group or one of them, over the time range chosen

readView({ search: '', device_search: '', ...RSSI_RANGE });

const map = createGatewayMap(gatewayId => selectGateway(gatewayId, changed));
const params = () => ({ hours: view.hours, ...scopeParams() });
const put = (id, html) => { document.getElementById(id).innerHTML = html; };

// ---- The gateways ----

function showGateways() {
  const selected = selectedGateway();
  showGatewayTabs();
  document.getElementById('gateway-info-panel').classList.toggle('hidden', !selected);
  if (selected) {
    put('gateway-info-id', escapeHtml(selected.gateway_id));
    put('gateway-info-name', escapeHtml(selected.name || 'Unnamed'));
    put('gateway-info-alias', escapeHtml(selected.alias || '—'));
    put('gateway-info-group', escapeHtml(selected.group_name || '—'));
  }
  map.show(selected ? [selected] : gateways.filter(inGroup), [view.hours, view.mode, view.group, view.gw].join());
}

// ---- The figures ----

function showFigures(summary, { stats: spectrum }, { stats: down }) {
  setStat('stat-packets', formatNumber(summary.total_packets));
  setStat('stat-devices', formatNumber(summary.unique_devices));
  setStat('stat-airtime', formatAirtime(summary.total_airtime_ms));

  const share = (id, percent, medium, high) =>
    setStat(id, formatPercent(percent), percent >= high ? 'duty-high' : percent >= medium ? 'duty-medium' : 'duty-low');
  share('stat-rx-airtime', spectrum.rx_airtime_percent, 1, 5);
  share('stat-tx-duty', spectrum.tx_duty_cycle_percent, 0.5, 1);

  setStat('stat-downlinks', formatNumber(down.downlinks));
  setStat('stat-ack-ok', formatNumber(down.tx_ack_ok), 'duty-low');
  setStat('stat-ack-fail', formatNumber(down.tx_ack_failed), down.tx_ack_failed > 0 ? 'duty-high' : 'duty-low');
}

// The smaller, the more decimals
function formatPercent(percent) {
  if (percent === 0) return '0%';
  return `${percent.toFixed(percent >= 1 ? 2 : percent >= 0.01 ? 3 : percent >= 0.001 ? 4 : 5)}%`;
}

// ---- The traffic by operator ----

const STEPS = { '5m': 300_000, '1h': 3_600_000, '1d': 86_400_000 };
const trafficStep = () => (view.hours <= 6 ? '5m' : view.hours <= 24 ? '1h' : '1d');

let solo = null;      // the operator shown alone, by a click on the legend; another click: all of them

const TRAFFIC_OPTIONS = {
  ...CHART_OPTIONS,
  plugins: {
    legend: {
      ...LEGEND,
      onClick(event, { text }, { chart }) {
        solo = solo === text ? null : text;
        for (const dataset of chart.data.datasets) dataset.hidden = solo !== null && dataset.label !== solo;
        chart.update();
      },
    },
  },
};

function showTraffic({ data }) {
  // Every step of the time range: a time without traffic shows. The days are those of UTC.
  const size = STEPS[trafficStep()];
  const times = [];
  for (let t = Math.floor((Date.now() - view.hours * 3_600_000) / size) * size; t <= Date.now(); t += size) times.push(t);

  const operators = new Map();
  for (const { timestamp, group, value } of data) {
    if (!operators.has(group)) operators.set(group, new Map());
    operators.get(group).set(Date.parse(timestamp), value);
  }
  if (!operators.has(solo)) solo = null;

  drawChart('traffic-chart', 'line', {
    labels: times.map(t => (size < STEPS['1d'] ? formatTime(t) : formatDay(t, 'UTC'))),
    datasets: [...operators].map(([operator, values]) => ({
      label: operator,
      data: times.map(t => values.get(t) ?? 0),
      borderColor: operatorColor(operator),
      backgroundColor: operatorColor(operator),
      tension: 0.3,
      hidden: solo !== null && operator !== solo,
    })),
  }, TRAFFIC_OPTIONS);
}

// ---- The operators: their packets on the chart, their devices in the list ----

const OPERATOR_OPTIONS = {
  radius: '70%',
  responsive: true,
  maintainAspectRatio: false,
  plugins: { legend: { position: 'right', labels: { ...LEGEND.labels, padding: 4, font: { size: 12 } } } },
};

function showOperators({ operators }) {
  const share = (o, field) => o[field] / operators.reduce((sum, other) => sum + other[field], 0) * 100;

  drawChart('operator-chart', 'doughnut', {
    labels: operators.map(o => `${o.operator} ${share(o, 'packet_count').toFixed(1)}%`),
    datasets: [{
      data: operators.map(o => o.packet_count),
      backgroundColor: operators.map(o => operatorColor(o.operator)),
      borderWidth: 0,
    }],
  }, OPERATOR_OPTIONS);

  put('breakdown-operator', operators.map(o => {
    const color = escapeHtml(view.mode === 'chirpstack' ? applicationColor(o.operator) : operatorColor(o.operator));
    return `
      <div class="breakdown-row">
        <div class="flex items-center justify-between mb-1">
          <span class="text-sm font-medium" style="color: ${color}">${escapeHtml(o.operator)}</span>
          <span class="text-xs text-gray-400">${o.unique_devices} dev</span>
        </div>
        <div class="breakdown-bar">
          <div class="breakdown-bar-fill" style="width: ${share(o, 'unique_devices').toFixed(0)}%; background: ${color}"></div>
        </div>
        <div class="text-xs text-gray-500 mt-1">${formatNumber(o.packet_count)} pkts · ${formatAirtime(o.total_airtime_ms)}</div>
      </div>`;
  }).join('') || emptyHtml('No data'));
}

// ---- The channels and the spreading factors ----

function showUsage({ channels }, { spreadingFactors }) {
  drawBars('channel-chart', channels.map(c => formatMhz(c.frequency)), channels.map(c => c.packet_count), '#3b82f6');
  drawBars('sf-chart', spreadingFactors.map(s => `SF${s.spreading_factor}`), spreadingFactors.map(s => s.packet_count),
    spreadingFactors.map(s => sfColor(s.spreading_factor)));
}

// ---- The last join requests ----

function showJoins({ joins }) {
  put('recent-joins', joins.map(j => `
    <div class="join-item">
      <span class="eui">${escapeHtml(j.dev_eui)}</span>
      <span class="stats">${formatTime(j.timestamp)}</span>
    </div>`).join('') || emptyHtml('No join requests'));
}

// ---- The devices ----

// A line that leads to the page of the device
const deviceRow = (device, mine, main, stats) => `
  <a class="device-detail-item ${mine ? 'mine' : ''}" ${hrefHtml(deviceLink(device))}>
    <div class="device-detail-main">${main}</div>
    <div class="device-detail-stats">${stats}</div>
  </a>`;

const signalGroup = (label, value, level, range = '') => `
  <div class="device-signal-group">
    <span class="signal-label">${label}</span>
    <span class="signal-val ${level}">${value}</span>${range && `
    <span class="signal-range">${range}</span>`}
  </div>`;

const operatorBadge = operator =>
  `<span class="device-operator" style="color: ${escapeHtml(operatorColor(operator))}">${escapeHtml(operator || '?')}</span>`;

// Those over the limit of a European sub-band, the worst first. null: no traffic in these
// sub-bands, their limits do not apply.
function showDutyCycles({ devices }) {
  document.getElementById('duty-panel').classList.toggle('hidden', !devices);
  put('duty-list', devices?.map(d => {
    const id = escapeHtml(d.dev_addr || `${d.dev_eui} (joins)`);
    return deviceRow(d, isMyDevice(d.dev_addr), `
      <span class="device-addr">${escapeHtml(d.device_name) || id}</span>
      ${d.device_name ? `<span class="device-interval">${id}</span>` : ''}
      ${operatorBadge(d.operator)}
      <span class="device-sf">${formatSfRange(d)}</span>`, `
      <span class="device-sf">${d.band}</span>
      <div class="device-signal-group" title="Airtime over the busiest 60 minutes, and the limit of the sub-band">
        <span class="signal-label">Busiest hour</span>
        <span class="signal-val duty-high">${formatDuty(d.peak_percent)}</span>
        <span class="signal-label">limit ${d.limit_percent}%</span>
      </div>
      <span class="device-packets">${d.peak_frames} frames/h</span>
      <span class="device-lastseen" title="Last time over the limit">${formatAge(d.last_over)}</span>`);
  }).join('') || emptyHtml('No device over the limit'));
}

// All of them come, so that the search finds any; the list shows the first ones
const MAX_ROWS = 500;
let devices = [];

function showDevices() {
  const search = view.device_search.toLowerCase();
  const found = devices.filter(d =>
    [d.dev_addr, d.dev_eui, d.device_name, d.operator, d.application_id].join(' ').toLowerCase().includes(search));
  const chirpstack = view.mode === 'chirpstack';
  const more = found.length - MAX_ROWS;
  put('device-list', found.slice(0, MAX_ROWS).map(chirpstack ? chirpstackRow : gatewayRow).join('')
    + (more > 0 ? emptyHtml(`${more} more: search to find them`) : '')
    || emptyHtml(chirpstack
      ? 'No ChirpStack devices found. Publish to <code>application/+/device/+/event/up</code> to see data here.' : 'No devices'));
  showSummary(found);
}

function gatewayRow(d) {
  const mine = isMyDevice(d.dev_addr);
  return deviceRow(d, mine, `
    <span class="device-addr ${mine ? 'text-blue-400' : ''}">${escapeHtml(d.dev_addr)}</span>
    ${operatorBadge(d.operator)}
    <span class="device-sf">${formatSfRange(d)}</span>
    <span class="device-interval">${d.avg_interval_s > 0 ? formatInterval(d.avg_interval_s) : '—'}</span>
    <span class="device-packets">${formatNumber(d.packet_count)} pkts</span>`, `
    ${signalGroup('RSSI', d.avg_rssi.toFixed(0), rssiClass(d.avg_rssi), `${d.min_rssi}/${d.max_rssi}`)}
    ${signalGroup('SNR', d.avg_snr.toFixed(1), snrClass(d.avg_snr), `${d.min_snr.toFixed(1)}/${d.max_snr.toFixed(1)}`)}
    ${signalGroup('Loss', d.loss_percent > 0 ? `${d.loss_percent.toFixed(1)}%` : '0%', lossClass(d.loss_percent))}
    <span class="device-lastseen">${formatAge(d.last_seen)}</span>`);
}

function chirpstackRow(d) {
  return deviceRow(d, true, `
    <span class="device-addr text-green-400">${escapeHtml(d.device_name || d.dev_eui)}</span>
    <span class="device-operator text-white/50">${escapeHtml(d.dev_eui)}</span>
    <span class="device-packets">${formatNumber(d.packet_count)} pkts</span>`, `
    <span class="text-white/40 text-xs">${escapeHtml(d.operator)}</span>
    <span class="device-lastseen">${formatAge(d.last_seen)}</span>`);
}

// Not shown for now (see index.html)
function showSummary(devices) {
  const count = test => devices.filter(test).length;
  const mine = count(d => isMyDevice(d.dev_addr));
  const section = (title, rows) => `
    <div class="summary-section">
      <div class="summary-title">${title}</div>${rows.map(([label, value, color = '']) => `
      <div class="summary-row">
        <span class="${color}">${label}</span>
        <span class="${color} font-bold">${value}</span>
      </div>`).join('')}
    </div>`;
  put('breakdown-summary', section('Ownership', [
    ['Mine', mine, 'text-blue-400'],
    ['Unknown', devices.length - mine, 'text-gray-400'],
  ]) + section('Activity', [
    ['High (100+)', count(d => d.packet_count >= 100), 'text-green-400'],
    ['Med (10-99)', count(d => d.packet_count >= 10 && d.packet_count < 100), 'text-yellow-400'],
    ['Low (&lt;10)', count(d => d.packet_count < 10), 'text-gray-500'],
  ]) + section('Totals', [
    ['Devices', devices.length],
    ['Packets', formatNumber(devices.reduce((sum, d) => sum + d.packet_count, 0))],
  ]));
}

// ---- Loading ----

const failed = id => () => put(id, FAILED_HTML);

function loadDevices() {
  load('devices', [['devices', { ...params(), ...rssiParams(), limit: 10_000 }]], answer => {
    devices = answer.devices;
    showDevices();
  }, failed('device-list'));
}

function reload() {
  const scope = params();
  const spectrum = `spectrum/${encodeURIComponent(view.gw || 'all')}`;
  loadGateways(view.hours, showGateways);
  load('figures', [['stats/summary', scope], ['stats/duty-cycle', scope], ['stats/downlinks', scope]], showFigures);
  load('traffic', [['stats/timeseries', { ...scope, interval: trafficStep(), group_by: 'operator' }]], showTraffic);
  load('operators', [['stats/operators', scope]], showOperators, failed('breakdown-operator'));
  load('usage', [[`${spectrum}/channels`, scope], [`${spectrum}/spreading-factors`, scope]], showUsage);
  load('joins', [['joins', { ...scope, limit: 15 }]], showJoins, failed('recent-joins'));
  load('duty cycles', [['stats/duty-cycle/devices', scope]], showDutyCycles, failed('duty-list'));
  loadDevices();
}

// Another gateway or group: what is known of them shows at once
function changed() {
  showGateways();
  reload();
}

initTimeButtons(reload);
initModeSelect(reload);
initRssiRange(loadDevices);
initSearch('search-input', 'search', () => {});     // for the Packets page
initSearch('device-search', 'device_search', showDevices);
initGroupSelect(changed);
initGatewayTabs(changed);
initReset(changed);
showControls();

loadConfig().then(() => {
  reload();
  keepFresh(reload);
});
