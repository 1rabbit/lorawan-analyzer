// The map of the gateways on the dashboard (OpenLayers)

// onSelect(gatewayId): 'Switch to Gateway', in the popup of a gateway
function createGatewayMap(onSelect) {
  const card = document.getElementById('gateway-map-card');
  const popup = document.getElementById('gateway-map-popup');
  const at = (longitude, latitude) => ol.proj.fromLonLat([longitude, latitude]);

  const source = new ol.source.Vector();
  const style = new ol.style.Style({
    image: new ol.style.Circle({
      radius: 11,
      fill: new ol.style.Fill({ color: 'rgba(249, 115, 22, 0.8)' }),
      stroke: new ol.style.Stroke({ color: '#fff', width: 1 }),
    }),
    text: new ol.style.Text({ text: '\u{1F4E1}', font: '14px sans-serif', offsetY: 1 }),
  });
  const overlay = new ol.Overlay({
    element: popup,
    autoPan: { animation: { duration: 250 } },
    positioning: 'bottom-center',
    offset: [0, -15],
  });

  const fullscreen = document.createElement('div');
  fullscreen.className = 'ol-expand ol-unselectable ol-control';
  fullscreen.innerHTML = '<button type="button" title="Toggle Fullscreen"></button>';

  const WORLD = { center: at(0, 30), zoom: 1 };
  const map = new ol.Map({
    target: 'gateway-map',
    layers: [new ol.layer.Tile({ source: new ol.source.OSM() }), new ol.layer.Vector({ source, style })],
    overlays: [overlay],
    view: new ol.View({ ...WORLD, enableRotation: false }),
    controls: ol.control.defaults.defaults({ attribution: false }).extend([new ol.control.Control({ element: fullscreen })]),
  });

  // ---- Fullscreen ----

  function expand(on) {
    card.classList.toggle('expanded', on);
    document.body.classList.toggle('map-expanded', on);
    const path = on ? 'M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3'
      : 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7';
    fullscreen.firstChild.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
  }

  // ---- The popup of a gateway ----

  let opened = null;      // its id

  function describe(gateway) {
    const id = escapeHtml(gateway.gateway_id);
    const stat = (label, value) => `
      <div class="ol-popup-stat">
        <span class="ol-popup-stat-label">${label}</span>
        <span class="ol-popup-stat-value">${value}</span>
      </div>`;
    popup.innerHTML = `
      <div class="ol-popup-content">
        <button class="ol-popup-close" title="Close">&times;</button>
        <div class="ol-popup-title">${escapeHtml(gateway.name) || id}</div>
        ${gateway.name ? `<div class="ol-popup-id">${id}</div>` : ''}
        <div class="ol-popup-stats">
          ${stat('Packets', formatNumber(gateway.packet_count))}
          ${stat('Devices', formatNumber(gateway.unique_devices))}
          ${stat('Airtime', formatAirtime(gateway.total_airtime_ms))}
          ${stat('Last Seen', `${formatAge(gateway.last_seen)} ago`)}
        </div>
        <button class="ol-popup-switch-btn">Switch to Gateway</button>
      </div>`;
  }

  function openPopup(feature) {
    opened = feature.getId();
    describe(feature.get('gateway'));
    overlay.setPosition(feature.getGeometry().getCoordinates());
  }

  function closePopup() {
    opened = null;
    overlay.setPosition(undefined);
  }

  popup.addEventListener('click', e => {
    if (!e.target.matches('button')) return;
    const gatewayId = opened;
    closePopup();
    if (e.target.matches('.ol-popup-switch-btn')) onSelect(gatewayId);
  });

  // ---- The mouse and the keyboard ----

  fullscreen.firstChild.addEventListener('click', () => expand(!card.classList.contains('expanded')));
  map.on('click', e => {
    const [feature] = map.getFeaturesAtPixel(e.pixel);
    if (feature) openPopup(feature); else closePopup();
  });
  map.on('pointermove', e => { map.getTargetElement().style.cursor = map.hasFeatureAtPixel(e.pixel) ? 'pointer' : ''; });
  document.addEventListener('click', e => { if (!e.composedPath().includes(map.getTargetElement())) closePopup(); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (opened) closePopup(); else expand(false);
  });

  // ---- The gateways ----

  let shown = null;

  // choice: what they answer to. The map only moves for another one, not at each refresh.
  function show(gateways, choice) {
    const located = gateways.filter(g => g.latitude != null && g.longitude != null && (g.latitude || g.longitude));
    const wasEmpty = source.isEmpty();
    source.clear();
    source.addFeatures(located.map(gateway => {
      const feature = new ol.Feature(new ol.geom.Point(at(gateway.longitude, gateway.latitude)));
      feature.setId(gateway.gateway_id);
      feature.set('gateway', gateway);
      return feature;
    }));

    if (choice === shown && !wasEmpty) {
      const feature = opened && source.getFeatureById(opened);
      if (feature) describe(feature.get('gateway')); else closePopup();
      return;
    }
    const duration = shown === null ? undefined : 300;      // the first time, at once
    shown = choice;
    closePopup();
    if (located.length > 0) map.getView().fit(source.getExtent(), { padding: [50, 50, 50, 50], maxZoom: 12, duration });
    else map.getView().animate({ ...WORLD, duration });
  }

  expand(false);
  return { show };
}
