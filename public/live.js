// The Packets page: the last packets, then each one as it arrives. The server filters.

readView({ search: '', ...RSSI_RANGE, up: '1', join: '1', down: '1', ack: '1' });

const feed = createPacketFeed(document.getElementById('live-feed-container'), {
  countEl: document.getElementById('packet-count'),
});
const socket = liveSocket(feed.add, loadRecent);

function filters() {
  const types = Object.keys(PACKET_TYPES).filter(key => view[key] !== '0').map(key => PACKET_TYPES[key].type);
  return {
    ...scopeParams(),
    ...rssiParams(),
    ...(types.length < 4 && { types: types.join(',') }),
    ...(view.search && { search: view.search }),
  };
}

function loadRecent() {
  load('recent packets', [['packets/recent', { limit: 500, ...filters() }]], ({ packets }) => feed.show(packets));
}

function reload() {
  feed.showColumns();
  feed.clear();
  loadRecent();
  socket.listen(filters());
}

// Another gateway or group
function changed() {
  showGatewayTabs();
  reload();
}

// The time range of the other pages does not apply here: the gateways of the last 24 hours
const loadTabs = () => loadGateways(24, showGatewayTabs);

for (const key of Object.keys(PACKET_TYPES)) {
  const button = document.getElementById(`toggle-${key}`);
  controls.push(() => button.classList.toggle('active', view[key] !== '0'));
  button.addEventListener('click', () => {
    view[key] = view[key] === '0' ? '1' : '0';
    showControls();
    saveView();
    reload();
  });
}
initSearch('search-input', 'search', reload, 1000);
initRssiRange(reload);
initModeSelect(() => { loadTabs(); reload(); });
initGroupSelect(changed);
initGatewayTabs(changed);
initReset(() => { loadTabs(); reload(); });
showControls();

loadConfig().then(() => {
  loadTabs();
  reload();
});
