(() => {
  'use strict';

  const $ = id => document.getElementById(id);

  const defaults = {
    base: 'https://mdrrmo-api-stli.onrender.com',
    list: '/api/incidents/list.php',
    detail: '/api/incidents/view.php',
    dispatch: '/api/dispatch/create.php',
    dispatchList: '/api/dispatch/list.php',
    events: ''
  };

  let config = {...defaults};
  let incidents = [];
  let selected = null;
  let map = null;
  let markers = [];
  let eventSource = null;
  let knownIds = new Set();
  let notificationsEnabled = false;
  let lastLoadAt = null;
  let hasBaseline = false;

  function readConfig() {
    try {
      const saved = JSON.parse(
        localStorage.getItem('mdrrmo-command-config') || '{}'
      );

      config = {...defaults, ...saved};

      if (config.list === '/public/api/incidents/list.php') {
        config.list = defaults.list;
      }

      if (config.detail === '/public/api/incidents/view.php') {
        config.detail = defaults.detail;
      }

      if (config.dispatch === '/public/api/dispatch/create.php') {
        config.dispatch = defaults.dispatch;
      }
    } catch (error) {
      config = {...defaults};
    }
  }

  function saveConfig() {
    localStorage.setItem(
      'mdrrmo-command-config',
      JSON.stringify(config)
    );
  }

  function endpoint(path) {
    return config.base.replace(/\/$/, '') + '/' +
      path.replace(/^\//, '');
  }

  function showToast(title, message, error = false) {
    const node = document.createElement('div');
    node.className = 'toast' + (error ? ' error' : '');

    const b = document.createElement('b');
    b.textContent = title;

    const s = document.createElement('span');
    s.textContent = message;

    node.append(b, s);
    $('toastRegion').append(node);

    setTimeout(() => node.remove(), 6500);
  }

  function setConnection(ok, message) {
    $('connectionDot').className =
      'status-dot ' + (ok ? 'online' : 'offline');

    $('sideDot').className =
      'status-dot ' + (ok ? 'online' : 'offline');

    $('connectionText').textContent =
      ok ? 'API CONNECTED' : 'API DISCONNECTED';

    $('sideConnection').textContent =
      ok ? 'Connected' : 'Not connected';

    if (message) {
      $('queueFoot').textContent = message;
    }
  }

  function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c]));
  }

  function statusOf(item) {
    const s = String(item.status || 'reported').toLowerCase();

    if (
      s.includes('resolv') ||
      s === 'closed' ||
      s === 'completed'
    ) return 'resolved';

    if (
      s.includes('dispatch') ||
      s.includes('respond') ||
      s === 'in_progress'
    ) return 'dispatched';

    return 'reported';
  }

  function normalizeRows(payload) {
    if (Array.isArray(payload)) return payload;

    for (const key of [
      'incidents',
      'data',
      'reports',
      'results'
    ]) {
      if (Array.isArray(payload?.[key])) {
        return payload[key];
      }
    }

    if (payload?.report && Array.isArray(payload.report)) {
      return payload.report;
    }

    return [];
  }

  function incidentId(item) {
    return item.incident_id ??
      item.id ??
      item.report_id ??
      '—';
  }

  function formatDate(value) {
    if (!value) return '—';

    const d = new Date(value);

    return Number.isNaN(d.getTime())
      ? String(value)
      : d.toLocaleString('en-PH', {
          dateStyle: 'medium',
          timeStyle: 'short'
        });
  }

  function displayStatus(item) {
    const s = statusOf(item);

    return '<span class="status status-' +
      s + '">' + s + '</span>';
  }

  function renderStats() {
    const total = incidents.length;

    const reported = incidents.filter(
      x => statusOf(x) === 'reported'
    ).length;

    const dispatched = incidents.filter(
      x => statusOf(x) === 'dispatched'
    ).length;

    const resolved = incidents.filter(
      x => statusOf(x) === 'resolved'
    ).length;

    const affected = incidents.reduce(
      (sum, x) => sum + (Number(x.persons_affected) || 0),
      0
    );

    $('statTotal').textContent = total.toLocaleString();
    $('statReported').textContent = reported.toLocaleString();
    $('statAffected').textContent = affected.toLocaleString();
    $('statDispatched').textContent = dispatched.toLocaleString();
    $('statResolved').textContent = resolved.toLocaleString();
    $('navPending').textContent = reported;
  }

  function renderQueue() {
    const q = $('searchInput').value.trim().toLowerCase();
    const filter = $('statusFilter').value;

    const rows = incidents.filter(x =>
      (filter === 'all' || statusOf(x) === filter) &&
      [
        incidentId(x),
        x.emergency_type,
        x.description,
        x.status
      ].join(' ').toLowerCase().includes(q)
    );

    $('queueCount').textContent = rows.length + ' RECORDS';

    $('incidentRows').innerHTML = rows.length
      ? rows.map(x => {
          const id = incidentId(x);

          return `
            <tr data-id="${escapeHTML(id)}"
                class="${selected &&
                  String(incidentId(selected)) === String(id)
                  ? 'selected' : ''}">
              <td>
                <span class="incident-id">#${escapeHTML(id)}</span>
              </td>
              <td>
                <span class="type-label">
                  ${escapeHTML(x.emergency_type || 'Unspecified')}
                </span>
              </td>
              <td>
                <span class="incident-date">
                  ${escapeHTML(formatDate(
                    x.reported_at || x.created_at
                  ))}
                </span>
              </td>
              <td>${escapeHTML(x.persons_affected ?? '—')}</td>
              <td>${displayStatus(x)}</td>
              <td>
                <button class="view-button"
                        data-view="${escapeHTML(id)}">
                  View →
                </button>
              </td>
            </tr>
          `;
        }).join('')
      : `
        <tr>
          <td colspan="6" class="empty-cell">
            <span class="empty-icon">⌁</span>
            <b>No matching incidents</b>
            <small>
              ${incidents.length
                ? 'Try another search or filter.'
                : 'No incident records were returned by the API.'}
            </small>
          </td>
        </tr>
      `;

    $('queueFoot').textContent = lastLoadAt
      ? 'Last updated ' + lastLoadAt
      : 'Waiting for API connection';
  }

  function renderDetail(item) {
    if (!item) {
      $('incidentDetail').innerHTML = `
        <div class="detail-empty">
          <div class="empty-icon large">⌖</div>
          <b>No incident selected</b>
          <span>
            Select a report in the queue to inspect its details.
          </span>
        </div>
      `;

      $('dispatchIncident').value = '';
      $('dispatchSubmit').disabled = true;

      $('dispatchNotice').textContent =
        'Select an incident to prepare a response.';

      return;
    }

    const coords =
      item.latitude != null && item.longitude != null
        ? Number(item.latitude).toFixed(6) +
          ', ' + Number(item.longitude).toFixed(6)
        : 'GPS coordinates unavailable';

    $('incidentDetail').innerHTML = `
      <div class="detail-content">
        <div class="detail-type">
          <div>
            <span>EMERGENCY TYPE</span><br>
            <b>${escapeHTML(item.emergency_type || 'Unspecified')}</b>
          </div>
          ${displayStatus(item)}
        </div>

        <div class="detail-block">
          <span class="detail-label">DESCRIPTION</span>
          <div class="detail-value">
            ${escapeHTML(item.description || 'No description provided.')}
          </div>
        </div>

        <div class="detail-meta">
          <div class="meta-box">
            <span class="detail-label">PERSONS AFFECTED</span>
            <strong>${escapeHTML(item.persons_affected ?? '—')}</strong>
          </div>

          <div class="meta-box">
            <span class="detail-label">REPORT DATE</span>
            <strong style="font-size:10px">
              ${escapeHTML(formatDate(
                item.reported_at || item.created_at
              ))}
            </strong>
          </div>
        </div>

        <div class="detail-block">
          <span class="detail-label">GPS COORDINATES</span>
          <div class="detail-value">${escapeHTML(coords)}</div>
        </div>

        <div class="detail-block">
          <span class="detail-label">GPS ACCURACY</span>
          <div class="detail-value">
            ${escapeHTML(
              item.gps_accuracy ??
              item.gps_accuracy_m ??
              'Not provided'
            )}
            ${item.gps_accuracy || item.gps_accuracy_m ? ' m' : ''}
          </div>
        </div>

        <div class="detail-block">
          <span class="detail-label">INCIDENT REFERENCE</span>
          <div class="detail-value">
            #${escapeHTML(incidentId(item))}
          </div>
        </div>
      </div>
    `;

    $('dispatchIncident').value =
      '#' + incidentId(item) +
      ' • ' + (item.emergency_type || 'Incident');

    $('dispatchSubmit').disabled =
      !config.dispatch || statusOf(item) === 'resolved';

    $('dispatchNotice').textContent = config.dispatch
      ? 'Dispatch is available for the selected incident. Verify team details before submitting.'
      : 'Dispatch endpoint not configured. Add a verified dispatch endpoint in API Settings before sending assignments.';
  }

  function selectIncident(item) {
    selected = item;

    renderQueue();
    renderDetail(item);

    if (
      item &&
      item.latitude != null &&
      item.longitude != null &&
      map
    ) {
      map.setView([
        Number(item.latitude),
        Number(item.longitude)
      ], 14);
    }
  }

  function renderMap() {
    if (!map) return;

    markers.forEach(m => m.remove());
    markers = [];

    let valid = 0;

    incidents.forEach(item => {
      const lat = Number(item.latitude);
      const lon = Number(item.longitude);

      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        Math.abs(lat) > 90 ||
        Math.abs(lon) > 180
      ) return;

      valid++;

      const marker = L.marker([lat, lon]).addTo(map);

      marker.bindPopup(
        '<b>' + escapeHTML(item.emergency_type || 'Incident') +
        '</b><br>#' + escapeHTML(incidentId(item)) +
        '<br>' + escapeHTML(item.description || '')
      );

      marker.on('click', () => selectIncident(item));

      markers.push(marker);
    });

    $('mapCount').textContent = valid + ' mapped locations';

    if (valid === 1) {
      map.setView(markers[0].getLatLng(), 13);
    } else if (valid > 1) {
      map.fitBounds(
        L.featureGroup(markers).getBounds().pad(.15)
      );
    }
  }

  function announceNew(item) {
    const id = String(incidentId(item));

    if (knownIds.has(id)) return;

    knownIds.add(id);

    if (!hasBaseline) return;

    showToast(
      'New emergency report',
      'Incident #' + id + ' • ' +
      (item.emergency_type || 'Emergency report')
    );

    if (
      notificationsEnabled &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      new Notification('New MDRRMO incident', {
        body: 'Incident #' + id + ' • ' +
          (item.emergency_type || 'Emergency report')
      });
    }
  }

  async function loadIncidents({silent = false} = {}) {
    if (!config.base || !config.list) {
      setConnection(false, 'API endpoint is not configured');
      return;
    }

    try {
      const response = await fetch(endpoint(config.list), {
        headers: {Accept: 'application/json'},
        cache: 'no-store'
      });

      if (!response.ok) {
        throw new Error('API returned HTTP ' + response.status);
      }

      const payload = await response.json();

      if (
        payload?.ok === false ||
        payload?.success === false
      ) {
        throw new Error(
          payload.message || 'API reported an unsuccessful response'
        );
      }

      incidents = normalizeRows(payload);

      incidents.forEach(announceNew);
      hasBaseline = true;

      if (selected) {
        selected = incidents.find(
          x => String(incidentId(x)) ===
            String(incidentId(selected))
        ) || null;
      }

      renderStats();
      renderQueue();
      renderDetail(selected);
      renderMap();

      lastLoadAt = new Date().toLocaleTimeString('en-PH');

      setConnection(
        true,
        'Connected • ' + incidents.length + ' API records'
      );

      if (!silent) {
        showToast(
          'Dashboard updated',
          incidents.length +
            ' incident record(s) received from the API.'
        );
      }
    } catch (error) {
      setConnection(false, 'API connection failed');

      if (!silent) {
        showToast(
          'Unable to load incidents',
          error.message + ' Check the API URL and CORS settings.',
          true
        );
      }
    }
  }

  async function loadDetail(id) {
    if (!config.detail) {
      return incidents.find(
        x => String(incidentId(x)) === String(id)
      ) || null;
    }

    try {
      const url = new URL(endpoint(config.detail));
      url.searchParams.set('id', id);

      const response = await fetch(url, {
        headers: {Accept: 'application/json'},
        cache: 'no-store'
      });

      if (!response.ok) {
        throw new Error('HTTP ' + response.status);
      }

      const payload = await response.json();

      const detail =
        payload.incident ||
        payload.data ||
        payload.report ||
        payload;

      return detail && typeof detail === 'object'
        ? detail
        : null;

    } catch (error) {
      showToast(
        'Detail lookup unavailable',
        'Showing fields from the incident list instead. ' +
          error.message,
        true
      );

      return incidents.find(
        x => String(incidentId(x)) === String(id)
      ) || null;
    }
  }

  function initMap() {
    if (!window.L) {
      $('incidentMap').innerHTML = `
        <div class="detail-empty">
          Map library could not load. Check your network connection.
        </div>
      `;
      return;
    }

    map = L.map('incidentMap', {
      scrollWheelZoom: false
    }).setView([10.15, 125.05], 11);

    L.tileLayer(
      'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      {
        maxZoom: 19,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
      }
    ).addTo(map);
  }

  /* DISPATCH HISTORY */

  function createHistoryPanel() {
    if ($('dispatchHistoryPanel')) return;

    const panel = document.createElement('section');
    panel.id = 'dispatchHistoryPanel';
    panel.className = 'panel';
    panel.style.marginTop = '22px';
    panel.style.padding = '22px';
    panel.style.background = '#101f33';
    panel.style.border = '1px solid #243850';
    panel.style.borderRadius = '12px';
    panel.style.color = '#dce8f7';

    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:18px;flex-wrap:wrap">
        <div>
          <div class="eyebrow">FIELD OPERATIONS</div>
          <h3 style="margin:6px 0">Dispatch History</h3>
          <p style="margin:0;color:#8da4bf;font-size:13px">
            Previously saved responder assignments
          </p>
        </div>
        <button id="refreshDispatchHistory"
          class="refresh-button" type="button">
          ↻ Refresh history
        </button>
      </div>

      <div id="dispatchHistoryMessage"
        style="padding:14px;color:#91a9c5;font-size:13px">
        Loading dispatch history…
      </div>

      <div style="overflow-x:auto">
        <table style="width:100%;border-collapse:collapse;min-width:650px">
          <thead>
            <tr style="text-align:left;color:#8fa9c7;font-size:11px">
              <th style="padding:12px">DISPATCH ID</th>
              <th style="padding:12px">INCIDENT</th>
              <th style="padding:12px">TYPE</th>
              <th style="padding:12px">RESPONDER / TEAM</th>
              <th style="padding:12px">DATE</th>
            </tr>
          </thead>
          <tbody id="dispatchHistoryRows"></tbody>
        </table>
      </div>
    `;

    const footer = document.querySelector('.page-footer');

    if (footer) {
      footer.parentNode.insertBefore(panel, footer);
    } else {
      $('dispatch').parentNode.appendChild(panel);
    }

    $('refreshDispatchHistory').addEventListener(
      'click',
      () => loadDispatchHistory()
    );
  }

  async function loadDispatchHistory() {
    const message = $('dispatchHistoryMessage');
    const rows = $('dispatchHistoryRows');

    if (!message || !rows) return;

    message.textContent = 'Loading dispatch history…';
    rows.innerHTML = '';

    try {
      const response = await fetch(
        endpoint(config.dispatchList),
        {
          headers: {Accept: 'application/json'},
          cache: 'no-store'
        }
      );

      if (!response.ok) {
        throw new Error('HTTP ' + response.status);
      }

      const payload = await response.json();

      if (payload?.success === false || payload?.ok === false) {
        throw new Error(
          payload.message || 'Unable to retrieve dispatch history.'
        );
      }

      const records = normalizeRows(payload);

      if (!records.length) {
        message.textContent = 'No dispatch records found.';
        return;
      }

      message.textContent =
        records.length + ' dispatch record(s) retrieved.';

      rows.innerHTML = records.map(item => `
        <tr style="border-top:1px solid #263b54">
          <td style="padding:13px">
            #${escapeHTML(item.dispatch_id ?? '—')}
          </td>
          <td style="padding:13px">
            #${escapeHTML(item.incident_id ?? '—')}
          </td>
          <td style="padding:13px">
            ${escapeHTML(item.emergency_type || '—')}
          </td>
          <td style="padding:13px">
            ${escapeHTML(item.responder_name || '—')}
          </td>
          <td style="padding:13px">
            ${escapeHTML(formatDate(item.dispatched_at))}
          </td>
        </tr>
      `).join('');

    } catch (error) {
      message.textContent =
        'Unable to load dispatch history: ' + error.message;

      showToast(
        'Dispatch history unavailable',
        error.message + ' Check the API endpoint and CORS settings.',
        true
      );
    }
  }

  function openSettings() {
    $('apiBase').value = config.base;
    $('listPath').value = config.list;
    $('detailPath').value = config.detail;
    $('dispatchPath').value = config.dispatch;
    $('eventUrl').value = config.events;

    $('settingsFeedback').textContent = '';
    $('settingsModal').hidden = false;
  }

  function closeSettings() {
    $('settingsModal').hidden = true;
  }

  async function testConnection() {
    const old = {...config};

    config = {
      ...old,
      base: $('apiBase').value.trim(),
      list: $('listPath').value.trim(),
      detail: $('detailPath').value.trim(),
      dispatch: $('dispatchPath').value.trim(),
      events: $('eventUrl').value.trim()
    };

    $('settingsFeedback').textContent =
      'Testing incident list endpoint…';

    try {
      const response = await fetch(endpoint(config.list), {
        headers: {Accept: 'application/json'},
        cache: 'no-store'
      });

      if (!response.ok) {
        throw new Error('HTTP ' + response.status);
      }

      const data = await response.json();

      if (
        data?.ok === false ||
        data?.success === false
      ) {
        throw new Error(data.message || 'API returned an error');
      }

      $('settingsFeedback').textContent =
        'Connection successful. ' +
        normalizeRows(data).length +
        ' incident record(s) returned.';

    } catch (error) {
      $('settingsFeedback').textContent =
        'Connection failed: ' + error.message +
        ' (Check CORS and endpoint path.)';

    } finally {
      config = old;
    }
  }

  function connectEventStream() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }

    if (!config.events) return;

    try {
      eventSource = new EventSource(config.events);

      eventSource.addEventListener('incident.created', ev => {
        try {
          const item = JSON.parse(ev.data);
          announceNew(item);
          loadIncidents({silent: true});
        } catch (error) {}
      });

      eventSource.onopen = () => {
        showToast(
          'Live event stream connected',
          'New incident events can now trigger browser alerts.'
        );
      };

      eventSource.onerror = () => {
        eventSource.close();
        eventSource = null;
      };

    } catch (error) {}
  }

  async function dispatch(event) {
    event.preventDefault();

    if (!selected || !config.dispatch) return;

    const body = {
      incident_id: incidentId(selected),
      responder_name: $('responderName').value.trim(),
      responder_contact: $('responderContact').value.trim(),
      instructions: $('dispatchNotes').value.trim()
    };

    if (!body.responder_name) return;

    const button = $('dispatchSubmit');

    button.disabled = true;
    button.textContent = 'Submitting dispatch…';

    try {
      const response = await fetch(endpoint(config.dispatch), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify(body)
      });

      const result = await response.json().catch(() => ({}));

      if (
        !response.ok ||
        result.ok === false ||
        result.success === false
      ) {
        throw new Error(
          result.message || 'HTTP ' + response.status
        );
      }

      showToast(
        'Dispatch submitted',
        result.message ||
          'The API confirmed the dispatch request.'
      );

      $('dispatchForm').reset();

      await loadIncidents({silent: true});
      await loadDispatchHistory();

    } catch (error) {
      showToast(
        'Dispatch not confirmed',
        error.message,
        true
      );

    } finally {
      button.textContent = '⇧  Dispatch responder';

      button.disabled =
        !config.dispatch ||
        !selected ||
        statusOf(selected) === 'resolved';
    }
  }

  function tickClock() {
    const now = new Date();

    $('clock').textContent =
      now.toLocaleTimeString('en-PH', {hour12: false});

    $('today').textContent =
      now.toLocaleDateString('en-PH', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric'
      });
  }

  function bind() {
    $('refreshBtn').addEventListener(
      'click',
      () => {
        loadIncidents();
        loadDispatchHistory();
      }
    );

    $('searchInput').addEventListener(
      'input',
      renderQueue
    );

    $('statusFilter').addEventListener(
      'change',
      renderQueue
    );

    $('incidentRows').addEventListener(
      'click',
      async event => {
        const tr = event.target.closest('tr[data-id]');

        if (!tr) return;

        const id = tr.dataset.id;
        const item = await loadDetail(id);

        if (item) selectIncident(item);
      }
    );

    $('clearSelection').addEventListener(
      'click',
      () => selectIncident(null)
    );

    $('settingsOpen').addEventListener(
      'click',
      openSettings
    );

    $('settingsClose').addEventListener(
      'click',
      closeSettings
    );

    $('settingsModal').addEventListener(
      'click',
      event => {
        if (event.target === $('settingsModal')) {
          closeSettings();
        }
      }
    );

    $('testConnection').addEventListener(
      'click',
      testConnection
    );

    $('settingsForm').addEventListener(
      'submit',
      event => {
        event.preventDefault();

        config = {
          ...config,
          base: $('apiBase').value.trim().replace(/\/$/, ''),
          list: $('listPath').value.trim(),
          detail: $('detailPath').value.trim(),
          dispatch: $('dispatchPath').value.trim(),
          events: $('eventUrl').value.trim()
        };

        saveConfig();
        closeSettings();
        connectEventStream();

        loadIncidents();
        loadDispatchHistory();
      }
    );

    $('dispatchForm').addEventListener(
      'submit',
      dispatch
    );

    $('notificationToggle').addEventListener(
      'click',
      async () => {
        if (!('Notification' in window)) {
          showToast(
            'Notifications unavailable',
            'This browser does not support notifications.',
            true
          );
          return;
        }

        const permission = await Notification.requestPermission();

        notificationsEnabled = permission === 'granted';

        showToast(
          'Browser notifications',
          notificationsEnabled
            ? 'Notifications enabled.'
            : 'Permission was not granted.',
          !notificationsEnabled
        );
      }
    );

    $('menuToggle').addEventListener(
      'click',
      () => $('sidebar').classList.toggle('open')
    );

    document.querySelectorAll('.nav-item').forEach(a => {
      a.addEventListener(
        'click',
        () => $('sidebar').classList.remove('open')
      );
    });

    document.addEventListener(
      'visibilitychange',
      () => {
        if (!document.hidden) {
          loadIncidents({silent: true});
          loadDispatchHistory();
        }
      }
    );
  }

  readConfig();
  createHistoryPanel();
  bind();
  initMap();
  tickClock();

  setInterval(tickClock, 1000);

  $('year').textContent = new Date().getFullYear();
  $('apiBase').value = config.base;

  loadIncidents({silent: true});
  loadDispatchHistory();
  connectEventStream();

})();
