// The charts of the dashboard and of a device's page (Chart.js)

const AXIS = { ticks: { color: '#6b7280' }, grid: { color: '#374151' } };
const COUNT_AXIS = { ...AXIS, beginAtZero: true };
const LEGEND = { labels: { color: '#9ca3af', boxWidth: 12 } };
const axisTitle = (text, color = '#9ca3af') => ({ display: true, text, color });

const CHART_OPTIONS = {
  responsive: true,
  maintainAspectRatio: false,
  interaction: { mode: 'index', intersect: false },
  plugins: { legend: { display: false } },
  scales: { x: AXIS, y: COUNT_AXIS },
};

// Made the first time, then only what it shows changes
const charts = {};

function drawChart(id, type, data, options = CHART_OPTIONS) {
  const chart = charts[id] ??= new Chart(document.getElementById(id), { type, data: { datasets: [] } });
  chart.options = { ...options };
  chart.data = data;
  chart.update('none');
}

function drawBars(id, labels, counts, colors, options) {
  drawChart(id, 'bar', { labels, datasets: [{ label: 'Packets', data: counts, backgroundColor: colors, borderRadius: 4 }] }, options);
}

const SF_COLORS = { 8: '#84cc16', 9: '#eab308', 10: '#f97316', 11: '#ef4444', 12: '#dc2626' };
const sfColor = sf => SF_COLORS[sf] ?? '#22c55e';
const formatMhz = hz => (hz / 1_000_000).toFixed(1);
