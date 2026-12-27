// The page of one device: ?addr= by DevAddr, in the packets of the gateways, or ?eui= by DevEUI,
// in the events of ChirpStack. gateway= : as this gateway heard it.

readView();

const asked = new URLSearchParams(location.search);
const devAddr = asked.get('addr');
const id = devAddr || asked.get('eui');
const gatewayId = asked.get('gateway');
const source = `${devAddr ? 'devices' : 'cs-devices'}/${encodeURIComponent(id)}`;

const feed = createPacketFeed(document.getElementById('packets-container'), { ofDevice: true });

// ---- Loading ----

const FIGURES = ['profile', 'distributions', 'signal-trends', 'fcnt-timeline', 'intervals', 'packet-loss'];

function reload() {
  if (!id) return showError('No device address specified');
  const scope = { hours: view.hours, ...(gatewayId && { gateway_id: gatewayId }) };
  load('device', FIGURES.map(name => [`${source}/${name}`, scope]), showDevice,
    err => showError(err.status === 404 ? 'Device not found' : 'Failed to load device data'));
  load('duty cycle', [[`${source}/duty-cycle`, scope]], showDutyCycle, () => showDutyCycle({ bands: [] }));
  load('packets', [devAddr ? ['packets/recent', { ...scope, dev_addr: devAddr, limit: 200 }]
    : [`${source}/packets`, { ...scope, limit: 200 }]], ({ packets }) => feed.show(packets));
}

// 'loading', 'content' or 'error'
function showPart(name) {
  for (const part of ['loading', 'content', 'error']) document.getElementById(part).classList.toggle('hidden', part !== name);
}

function showError(text) {
  document.getElementById('error').textContent = text;
  showPart('error');
}

// ---- The header and the figures ----

function showName(name, operator = '', color = '', note = '') {
  document.title = `${name} - LoRaWAN Analyzer`;
  document.getElementById('device-addr').textContent = name;
  document.getElementById('device-operator').textContent = operator;
  document.getElementById('device-operator').style.color = color;
  document.getElementById('device-ownership').textContent = note;
}

function showDevice({ profile }, { distributions }, { trends }, { timeline }, { average_s, intervals }, { loss }) {
  // First: a chart takes the size of its place
  showPart('content');
  if (devAddr) {
    showName(id, profile.operator, operatorColor(profile.operator), isMyDevice(devAddr) ? '(My Device)' : '');
  } else {
    const application = profile.application_name || profile.application_id;
    showName(profile.device_name || id, application, applicationColor(application), '(ChirpStack)');
  }
  for (const [stat, time] of [['stat-first', profile.first_seen], ['stat-last', profile.last_seen]]) {
    document.getElementById(stat).textContent = `${formatDay(time)} ${formatTime(time)}`;
  }

  setStat('stat-packets', formatNumber(profile.packet_count));
  setStat('stat-missed', formatNumber(loss.total_missed));
  setStat('stat-loss', `${loss.loss_percent.toFixed(1)}%`, lossClass(loss.loss_percent));
  setStat('stat-airtime', formatAirtime(profile.total_airtime_ms));
  setStat('stat-interval', average_s > 0 ? formatInterval(average_s) : '-');
  setStat('stat-rssi', profile.avg_rssi.toFixed(1), rssiClass(profile.avg_rssi));
  setStat('stat-snr', profile.avg_snr.toFixed(1), snrClass(profile.avg_snr));
  setStat('stat-gateways', devAddr ? loss.per_gateway.length : '-');      // the events do not say them

  drawSignal('rssi-chart', 'RSSI', 'dBm', '59, 130, 246', trends.map(t => ({ x: Date.parse(t.timestamp), y: t.avg_rssi })));
  drawSignal('snr-chart', 'SNR', 'dB', '34, 197, 94', trends.map(t => ({ x: Date.parse(t.timestamp), y: t.avg_snr })));
  showDistributions(distributions);
  showPerGateway(loss.per_gateway);
  showTimeline(timeline);
  drawBars('interval-chart', intervals.map(i => formatInterval(i.interval_seconds)), intervals.map(i => i.count), '#8b5cf6', {
    ...CHART_OPTIONS,
    scales: {
      x: { ...AXIS, ticks: { ...AXIS.ticks, maxRotation: 45, minRotation: 45 } },
      y: { ...COUNT_AXIS, title: axisTitle('Packets') },
    },
  });
}

// Per European sub-band, all the gateways together: the busiest hour against the limit
function showDutyCycle({ bands }) {
  document.getElementById('duty-panel').classList.toggle('hidden', bands.length === 0);
  // The worst comes first
  setStat('stat-duty', bands.length > 0 ? formatDuty(bands[0].peak_percent) : '-', bands.length > 0 ? dutyClass(bands[0]) : '');
  // An address shared by several devices: say which one each line is about
  const shared = new Set(bands.map(b => b.dev_eui)).size > 1;
  document.getElementById('duty-list').innerHTML = bands.map(b => `
    <div class="breakdown-row">
      <div class="flex items-center justify-between mb-1">
        <span class="text-sm font-medium">${b.band}${shared ? ` <span class="text-xs text-gray-400">${escapeHtml(b.device_name || b.dev_eui || 'device unknown')}</span>` : ''}</span>
        <span class="text-xs text-gray-400">busiest hour <span class="${dutyClass(b)}">${formatDuty(b.peak_percent)}</span> (${b.peak_frames} frame${b.peak_frames === 1 ? '' : 's'}) · average ${formatDuty(b.average_percent)} · limit ${b.limit_percent}%</span>
      </div>
      <div class="breakdown-bar">
        <div class="breakdown-bar-fill ${dutyClass(b)}" style="width: ${Math.min(100, b.peak_percent / b.limit_percent * 100)}%; background: currentColor"></div>
      </div>
    </div>`).join('');
}

// ---- The charts ----

const timeAxis = () => ({
  type: 'time',
  time: { displayFormats: { minute: 'HH:mm', hour: view.hours > 24 ? 'MMM d HH:mm' : 'HH:mm' } },
  ticks: { ...AXIS.ticks, maxTicksLimit: 8 },
  grid: AXIS.grid,
});

function drawSignal(chart, label, unit, rgb, points) {
  drawChart(chart, 'line', {
    datasets: [{
      label: `${label} (${unit})`,
      data: points,
      borderColor: `rgb(${rgb})`,
      backgroundColor: `rgba(${rgb}, 0.1)`,
      pointRadius: 2,
      pointHoverRadius: 4,
      borderWidth: 1,
      fill: true,
    }],
  }, {
    ...CHART_OPTIONS,
    scales: { x: timeAxis(), y: { ...AXIS, ticks: { color: `rgb(${rgb})` }, title: axisTitle(unit, `rgb(${rgb})`) } },
  });
}

function showDistributions({ sf, frequency }) {
  drawBars('sf-chart', sf.map(s => `SF${s.value}`), sf.map(s => s.count), sf.map(s => sfColor(s.value)));
  const total = frequency.reduce((sum, f) => sum + f.count, 0);
  drawBars('freq-chart', frequency.map(f => formatMhz(f.value)), frequency.map(f => f.count),
    frequency.map(({ count }) => (count > total * 0.3 ? '#ef4444' : count > total * 0.15 ? '#eab308' : '#22c55e')));
}

const GATEWAY_COLORS = ['#22c55e', '#3b82f6', '#a855f7', '#f97316', '#eab308', '#ef4444', '#14b8a6'];

// The frames that each one received, the first ones also as a list with what it missed
function showPerGateway(gateways) {
  const color = i => GATEWAY_COLORS[i] ?? '#6b7280';
  drawChart('gateway-chart', 'doughnut', {
    labels: gateways.map(g => g.gateway_id),
    datasets: [{ data: gateways.map(g => g.received), backgroundColor: gateways.map((_, i) => color(i)), borderWidth: 0 }],
  }, { responsive: true, maintainAspectRatio: false, plugins: { legend: { ...LEGEND, position: 'right' } } });

  const total = gateways.reduce((sum, g) => sum + g.received, 0);
  document.getElementById('gateway-stats').innerHTML = gateways.slice(0, 5).map((g, i) => {
    const gateway = escapeHtml(g.gateway_id);
    const level = lossClass(g.loss_percent);
    return `
      <div class="flex justify-between text-xs">
        <span style="color: ${color(i)}" class="truncate max-w-[100px]" title="${gateway}">${gateway}</span>
        <span class="text-white/50">${g.received} (${(g.received / total * 100).toFixed(1)}%)<span class="${level === 'good' ? '' : level}">, loss ${g.loss_percent.toFixed(1)}%</span></span>
      </div>`;
  }).join('');
}

const HOUR_MS = 3_600_000;

// The frame counter and its holes, then the frames missed in each hour
function showTimeline(timeline) {
  const point = t => ({ x: Date.parse(t.timestamp), y: t.f_cnt });
  drawChart('fcnt-chart', 'line', {
    datasets: [{
      label: 'FCnt',
      data: timeline.map(point),
      borderColor: '#3b82f6',
      backgroundColor: 'rgba(59, 130, 246, 0.1)',
      pointRadius: 1,
      borderWidth: 1,
      fill: true,
    }, {
      label: 'Gaps',
      data: timeline.filter(t => t.gap).map(point),
      borderColor: '#ef4444',
      backgroundColor: '#ef4444',
      pointRadius: 5,
      pointStyle: 'triangle',
      showLine: false,
    }],
  }, {
    ...CHART_OPTIONS,
    plugins: { legend: LEGEND },
    scales: { x: timeAxis(), y: { ...AXIS, title: axisTitle('Frame Counter') } },
  });

  const hourOf = t => Math.floor(Date.parse(t.timestamp) / HOUR_MS) * HOUR_MS;
  const missed = new Map();
  if (timeline.length > 0) {
    for (let hour = hourOf(timeline[0]); hour <= hourOf(timeline.at(-1)); hour += HOUR_MS) missed.set(hour, 0);
  }
  for (const t of timeline) missed.set(hourOf(t), missed.get(hourOf(t)) + t.missed);
  drawChart('loss-chart', 'bar', {
    datasets: [{
      label: 'Missed Packets',
      data: [...missed].map(([x, y]) => ({ x, y })),
      backgroundColor: [...missed.values()].map(count => (count > 10 ? '#ef4444' : count > 0 ? '#fbbf24' : '#22c55e')),
      borderRadius: 2,
    }],
  }, { ...CHART_OPTIONS, scales: { x: timeAxis(), y: { ...COUNT_AXIS, title: axisTitle('Missed') } } });
}

// ---- The start ----

initTimeButtons(reload);
showControls();
showName(id || 'Device Details');
loadConfig().then(reload);
