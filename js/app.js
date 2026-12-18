/* 混动路书 · 界面逻辑（无构建、无依赖、可直接 file:// 打开） */
(function () {
  'use strict';

  const DATA = window.ROADBOOK_DATA;
  const E = window.RoadbookEngine;
  const VEHICLES = (DATA && DATA.vehicles) || [];

  if (!DATA || !E || !VEHICLES.length) {
    const panel = document.getElementById('result-panel');
    if (panel) panel.innerHTML = '<div class="result-empty"><h2>车型库没有加载成功</h2><p>请确认 js/vehicles.js 与 index.html 在同一目录。</p></div>';
    return;
  }

  const KEYS = {
    calib: 'roadbook.calibrations.v1',
    trips: 'roadbook.trips.v1',
    last: 'roadbook.lastTrip.v1'
  };

  const state = {
    tab: 'planner',
    trip: null,
    plan: null,
    calibrations: {},
    savedTrips: [],
    garage: { page: 1, perPage: 30, query: '', type: '', brand: '', cls: '', sort: 'brand' },
    solveTimer: null
  };

  // ---------- small helpers ----------
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(n, d) {
    d = d == null ? 1 : d;
    if (n == null || n === '' || !isFinite(Number(n))) return '—';
    return Number(n).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtInt(n) { return fmt(n, 0); }
  function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function uid() { return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function today() { return new Date().toLocaleDateString('zh-CN'); }

  const store = {
    get: function (k, fallback) {
      try { const raw = localStorage.getItem(k); return raw ? JSON.parse(raw) : fallback; }
      catch (e) { return fallback; }
    },
    set: function (k, v) {
      try { localStorage.setItem(k, JSON.stringify(v)); return true; }
      catch (e) { return false; }
    },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) {} }
  };

  let toastTimer = null;
  function toast(msg) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('is-show'); }, 2800);
  }

  // ---------- vehicle indexes ----------
  const vehicleById = new Map(VEHICLES.map(function (v) { return [v.id, v]; }));
  const seriesById = new Map();
  const trimsBySeries = new Map();
  const seriesByBrand = new Map();

  VEHICLES.forEach(function (v) {
    if (!seriesById.has(v.seriesId)) {
      seriesById.set(v.seriesId, { seriesId: v.seriesId, seriesName: v.series, brand: v.brand });
    }
    if (!trimsBySeries.has(v.seriesId)) trimsBySeries.set(v.seriesId, []);
    trimsBySeries.get(v.seriesId).push(v);
  });
  trimsBySeries.forEach(function (arr) {
    arr.sort(function (a, b) { return (a.priceWan || 0) - (b.priceWan || 0) || String(a.trim).localeCompare(String(b.trim), 'zh-Hans-CN'); });
  });
  VEHICLES.forEach(function (v) {
    if (!seriesByBrand.has(v.brand)) seriesByBrand.set(v.brand, []);
    const arr = seriesByBrand.get(v.brand);
    if (!arr.some(function (s) { return s.seriesId === v.seriesId; })) arr.push(seriesById.get(v.seriesId));
  });
  seriesByBrand.forEach(function (arr) {
    arr.sort(function (a, b) { return String(a.seriesName).localeCompare(String(b.seriesName), 'zh-Hans-CN'); });
  });
  const BRANDS = Array.from(seriesByBrand.keys()).sort(function (a, b) { return String(a).localeCompare(String(b), 'zh-Hans-CN'); });
  const CLASSES = Array.from(new Set(VEHICLES.map(function (v) { return v.class; }).filter(Boolean)))
    .sort(function (a, b) { return String(a).localeCompare(String(b), 'zh-Hans-CN'); });

  function getVehicle(id) {
    return vehicleById.get(id) || vehicleById.get(state.trip && state.trip.vehicleId) || VEHICLES[0];
  }

  // ---------- sample / blank / normalize ----------
  function sampleTrip() {
    const sampleVehicle = vehicleById.get('s5761-71480') || VEHICLES[0];
    return {
      name: '皖浙 3 日 · 千岛湖一线',
      vehicleId: sampleVehicle.id,
      startSoc: 70,
      startFuelL: 30,
      tempC: 8,
      acMode: 'auto',
      acCoolThreshold: 28,
      acHeatThreshold: 12,
      socFloor: 15,
      chargeCap: 85,
      fuelPrice: 7.8,
      restoreElecPrice: 0.55,
      timeValuePerHour: 0,
      driveStyle: 'normal',
      allowEngineCharge: false,
      preferEndEv: true,
      legs: [
        { name: 'D1 上海 → 黄山屯溪', distanceKm: 410, hours: 4.6, tempC: null, acMode: 'inherit', charger: { enabled: true, kind: 'ac', price: 0.8, powerKw: 7 } },
        { name: 'D2 黄山 → 千岛湖', distanceKm: 200, hours: 2.8, tempC: null, acMode: 'inherit', charger: { enabled: true, kind: 'ac', price: 0.8, powerKw: 7 } },
        { name: 'D3 千岛湖 → 杭州', distanceKm: 150, hours: 1.9, tempC: null, acMode: 'inherit', charger: { enabled: false, kind: 'ac', price: 0.8, powerKw: 7 } },
        { name: 'D3 杭州市区', distanceKm: 40, hours: 1.4, tempC: null, acMode: 'inherit', charger: { enabled: false, kind: 'ac', price: 0.8, powerKw: 7 } }
      ]
    };
  }

  function defaultCharger() {
    return { enabled: false, kind: 'ac', price: 0.8, powerKw: 7 };
  }

  function normalizeLeg(l) {
    const ch = l.charger && typeof l.charger === 'object'
      ? Object.assign({}, defaultCharger(), l.charger)
      : defaultCharger();
    return {
      name: l.name || '',
      distanceKm: l.distanceKm == null ? 0 : Number(l.distanceKm),
      hours: l.hours === '' || l.hours == null ? null : Number(l.hours),
      tempC: l.tempC === '' || l.tempC == null ? null : Number(l.tempC),
      acMode: 'inherit',
      charger: ch
    };
  }

  function blankTrip() {
    return {
      name: '新的路书',
      vehicleId: (getVehicle() || VEHICLES[0]).id,
      startSoc: 70,
      startFuelL: 30,
      tempC: 15,
      acMode: 'auto',
      acCoolThreshold: 28,
      acHeatThreshold: 12,
      socFloor: 15,
      chargeCap: 85,
      fuelPrice: 7.8,
      restoreElecPrice: 0.55,
      timeValuePerHour: 0,
      driveStyle: 'normal',
      allowEngineCharge: false,
      preferEndEv: false,
      legs: [
        { name: '第 1 段', distanceKm: 200, hours: 2.2, tempC: null, acMode: 'inherit', charger: defaultCharger() }
      ]
    };
  }

  function normalizeTrip(t) {
    t = t || {};
    const fallback = blankTrip();
    const base = {
      name: typeof t.name === 'string' ? t.name : fallback.name,
      vehicleId: vehicleById.has(t.vehicleId) ? t.vehicleId : fallback.vehicleId,
      startSoc: t.startSoc == null || t.startSoc === '' ? 70 : Number(t.startSoc),
      startFuelL: t.startFuelL == null || t.startFuelL === '' ? 30 : Number(t.startFuelL),
      tempC: t.tempC == null || t.tempC === '' ? 15 : Number(t.tempC),
      acMode: t.acMode || 'auto',
      acCoolThreshold: t.acCoolThreshold == null || t.acCoolThreshold === '' ? 28 : Number(t.acCoolThreshold),
      acHeatThreshold: t.acHeatThreshold == null || t.acHeatThreshold === '' ? 12 : Number(t.acHeatThreshold),
      socFloor: t.socFloor == null || t.socFloor === '' ? 15 : Number(t.socFloor),
      chargeCap: t.chargeCap == null || t.chargeCap === '' ? 85 : Number(t.chargeCap),
      fuelPrice: t.fuelPrice == null || t.fuelPrice === '' ? 7.8 : Number(t.fuelPrice),
      restoreElecPrice: t.restoreElecPrice == null || t.restoreElecPrice === '' ? 0.55 : Number(t.restoreElecPrice),
      timeValuePerHour: t.timeValuePerHour == null || t.timeValuePerHour === '' ? 0 : Number(t.timeValuePerHour),
      driveStyle: t.driveStyle || 'normal',
      allowEngineCharge: !!t.allowEngineCharge,
      preferEndEv: !!t.preferEndEv,
      legs: Array.isArray(t.legs) && t.legs.length ? t.legs.map(normalizeLeg) : fallback.legs
    };
    if (t.id) base.id = t.id;
    return base;
  }

  function getCalib(vehicleId) {
    return state.calibrations[vehicleId] || null;
  }

  function solveTripObject() {
    const cal = getCalib(state.trip.vehicleId);
    const t = clone(state.trip);
    t.calib = cal ? {
      evRate: cal.evRate == null ? null : Number(cal.evRate),
      fuelDepleted: cal.fuelDepleted == null ? null : Number(cal.fuelDepleted),
      fuelHold: cal.fuelHold == null ? null : Number(cal.fuelHold)
    } : {};
    return t;
  }

  // ---------- tabs ----------
  function switchView(view) {
    const views = ['planner', 'garage', 'calib', 'about'];
    if (views.indexOf(view) < 0) view = 'planner';
    state.tab = view;
    views.forEach(function (v) {
      const sec = $('view-' + v);
      if (sec) {
        sec.hidden = v !== view;
        sec.classList.toggle('is-active', v === view);
      }
    });
    document.querySelectorAll('.tab-btn').forEach(function (b) {
      const on = b.dataset.view === view;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (view === 'garage') renderGarage();
    if (view === 'calib') renderCalibView();
    if (view === 'planner') { syncVehicleSelects(getVehicle()); }
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) {}
  }

  function initTabs() {
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { switchView(btn.dataset.view); });
    });
    document.addEventListener('click', function (ev) {
      const a = ev.target.closest('[data-view-link]');
      if (a) {
        ev.preventDefault();
        switchView(a.dataset.viewLink);
      }
    });
  }

  // ---------- vehicle selector ----------
  function fillBrandOptions() {
    $('f-brand').innerHTML = BRANDS.map(function (b) { return '<option value="' + esc(b) + '">' + esc(b) + '</option>'; }).join('');
    $('g-brand').innerHTML = '<option value="">全部厂商</option>' + BRANDS.map(function (b) { return '<option value="' + esc(b) + '">' + esc(b) + '</option>'; }).join('');
    $('g-class').innerHTML = '<option value="">全部级别</option>' + CLASSES.map(function (c) { return '<option value="' + esc(c) + '">' + esc(c) + '</option>'; }).join('');
  }

  function fillSeriesOptions(brand, selected) {
    const list = seriesByBrand.get(brand) || [];
    $('f-series').innerHTML = list.map(function (s) {
      return '<option value="' + s.seriesId + '">' + esc(s.seriesName) + '</option>';
    }).join('');
    if (selected && list.some(function (s) { return String(s.seriesId) === String(selected); })) $('f-series').value = String(selected);
  }

  function fillTrimOptions(seriesId, selected) {
    const list = trimsBySeries.get(Number(seriesId)) || [];
    $('f-trim').innerHTML = list.map(function (v) {
      const price = v.priceWan ? ' · ' + fmt(v.priceWan, 2) + ' 万' : '';
      return '<option value="' + esc(v.id) + '">' + esc(v.trim) + price + '</option>';
    }).join('');
    if (selected && list.some(function (v) { return v.id === selected; })) $('f-trim').value = selected;
  }

  function syncVehicleSelects(vehicle) {
    if (!vehicle) return;
    $('f-brand').value = vehicle.brand;
    fillSeriesOptions(vehicle.brand, vehicle.seriesId);
    fillTrimOptions(vehicle.seriesId, vehicle.id);
  }

  function setVehicle(id) {
    if (!vehicleById.has(id)) return;
    state.trip.vehicleId = id;
    const v = getVehicle(id);
    syncVehicleSelects(v);
    updateCarSummary();
    renderCalibView();
    updateAcAdvice();
    saveLastTrip();
    scheduleSolve();
  }

  // ---------- planner controls ----------
  const SETTING_NUMBERS = [
    ['f-soc', 'startSoc'], ['f-fuel', 'startFuelL'], ['f-temp', 'tempC'], ['f-gasp', 'fuelPrice'],
    ['f-restore', 'restoreElecPrice'],
    ['f-tval', 'timeValuePerHour'], ['f-floor', 'socFloor'], ['f-cap', 'chargeCap'],
    ['f-coolt', 'acCoolThreshold'], ['f-heatt', 'acHeatThreshold']
  ];

  function readNumber(el) {
    return el.value === '' ? null : Number(el.value);
  }

  function syncControlsFromTrip() {
    const t = state.trip;
    $('f-name').value = t.name || '';
    $('f-soc').value = t.startSoc;
    $('f-fuel').value = t.startFuelL;
    $('f-temp').value = t.tempC;
    $('f-gasp').value = t.fuelPrice;
    $('f-restore').value = t.restoreElecPrice;
    $('f-tval').value = t.timeValuePerHour;
    $('f-floor').value = t.socFloor;
    $('f-cap').value = t.chargeCap;
    $('f-coolt').value = t.acCoolThreshold;
    $('f-heatt').value = t.acHeatThreshold;
    $('f-ac').value = t.acMode;
    $('f-style').value = t.driveStyle;
    $('f-allowcharge').checked = !!t.allowEngineCharge;
    $('f-endev').checked = !!t.preferEndEv;
    syncVehicleSelects(getVehicle());
    renderLegs();
    updateCarSummary();
    updateAcAdvice();
    updateLegSummary();
    renderCalibView();
    updateSavedSelect();
  }

  function afterTripEdit() {
    saveLastTrip();
    updateAcAdvice();
    updateLegSummary();
    scheduleSolve();
  }

  function saveLastTrip() {
    store.set(KEYS.last, state.trip);
  }

  function initPlannerEvents() {
    $('f-brand').addEventListener('change', function (e) {
      const brand = e.target.value;
      const list = seriesByBrand.get(brand) || [];
      const firstSeries = list[0];
      fillSeriesOptions(brand, firstSeries ? firstSeries.seriesId : null);
      const trims = firstSeries ? (trimsBySeries.get(firstSeries.seriesId) || []) : [];
      fillTrimOptions(firstSeries ? firstSeries.seriesId : null, trims[0] ? trims[0].id : null);
      if (trims[0]) setVehicle(trims[0].id);
    });
    $('f-series').addEventListener('change', function (e) {
      const sid = Number(e.target.value);
      const trims = trimsBySeries.get(sid) || [];
      fillTrimOptions(sid, trims[0] ? trims[0].id : null);
      if (trims[0]) setVehicle(trims[0].id);
    });
    $('f-trim').addEventListener('change', function (e) { setVehicle(e.target.value); });

    SETTING_NUMBERS.forEach(function (pair) {
      const el = $(pair[0]);
      el.addEventListener('input', function () {
        state.trip[pair[1]] = readNumber(el);
        afterTripEdit();
      });
    });
    $('f-name').addEventListener('input', function (e) {
      state.trip.name = e.target.value;
      saveLastTrip();
    });
    $('f-ac').addEventListener('change', function (e) { state.trip.acMode = e.target.value; afterTripEdit(); });
    $('f-style').addEventListener('change', function (e) { state.trip.driveStyle = e.target.value; afterTripEdit(); });
    $('f-allowcharge').addEventListener('change', function (e) { state.trip.allowEngineCharge = e.target.checked; afterTripEdit(); });
    $('f-endev').addEventListener('change', function (e) { state.trip.preferEndEv = e.target.checked; afterTripEdit(); });

    $('trip-form').addEventListener('submit', function (e) {
      e.preventDefault();
      solveNow();
      if (window.matchMedia && window.matchMedia('(max-width: 1080px)').matches) {
        setTimeout(function () {
          const panel = $('result-panel');
          if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 60);
      }
    });

    $('btn-add-leg').addEventListener('click', function () {
      const n = state.trip.legs.length + 1;
      state.trip.legs.push({
        name: '第 ' + n + ' 段',
        distanceKm: 100,
        hours: 1.2,
        tempC: null,
        acMode: 'inherit',
        charger: defaultCharger()
      });
      renderLegs();
      updateLegSummary();
      saveLastTrip();
      scheduleSolve();
      const inputs = $('legs').querySelectorAll('.leg');
      if (inputs.length) inputs[inputs.length - 1].scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    renderLegsDelegation();
  }

  function renderLegsDelegation() {
    const root = $('legs');
    root.addEventListener('input', function (e) {
      const legEl = e.target.closest('.leg');
      if (!legEl) return;
      const i = Number(legEl.dataset.index);
      const leg = state.trip.legs[i];
      if (!leg) return;
      const f = e.target.dataset.field;
      if (!f) return;
      if (f === 'name') leg.name = e.target.value;
      else if (f === 'distanceKm') leg.distanceKm = readNumber(e.target);
      else if (f === 'hours') leg.hours = readNumber(e.target);
      else if (f === 'tempC') leg.tempC = readNumber(e.target);
      else if (f === 'charger.price') leg.charger.price = readNumber(e.target);
      else if (f === 'charger.powerKw') leg.charger.powerKw = readNumber(e.target);
      updateLegFoot(i);
      updateLegSummary();
      saveLastTrip();
      scheduleSolve();
    });
    root.addEventListener('change', function (e) {
      const legEl = e.target.closest('.leg');
      if (!legEl) return;
      const i = Number(legEl.dataset.index);
      const leg = state.trip.legs[i];
      if (!leg) return;
      const action = e.target.dataset.action;
      if (action === 'toggle-charger') {
        leg.charger.enabled = e.target.checked;
        if (leg.charger.enabled) {
          const def = E.CHARGER_DEFAULTS[leg.charger.kind] || E.CHARGER_DEFAULTS.ac;
          if (leg.charger.price == null || leg.charger.price === '') leg.charger.price = def.price;
          if (leg.charger.powerKw == null || leg.charger.powerKw === '') leg.charger.powerKw = def.powerKw;
        }
        renderLegs();
        updateLegSummary();
        saveLastTrip();
        scheduleSolve();
        return;
      }
      const f = e.target.dataset.field;
      if (f === 'charger.kind') {
        leg.charger.kind = e.target.value;
        const def = E.CHARGER_DEFAULTS[leg.charger.kind] || E.CHARGER_DEFAULTS.ac;
        leg.charger.price = def.price;
        leg.charger.powerKw = def.powerKw;
        renderLegs();
        updateLegSummary();
        saveLastTrip();
        scheduleSolve();
      }
    });
    root.addEventListener('click', function (e) {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const legEl = btn.closest('.leg');
      if (!legEl) return;
      const i = Number(legEl.dataset.index);
      const action = btn.dataset.action;
      if (action === 'up' && i > 0) {
        const tmp = state.trip.legs[i - 1]; state.trip.legs[i - 1] = state.trip.legs[i]; state.trip.legs[i] = tmp;
      } else if (action === 'down' && i < state.trip.legs.length - 1) {
        const tmp = state.trip.legs[i + 1]; state.trip.legs[i + 1] = state.trip.legs[i]; state.trip.legs[i] = tmp;
      } else if (action === 'delete') {
        if (state.trip.legs.length <= 1) { toast('至少要保留一段行程'); return; }
        state.trip.legs.splice(i, 1);
      } else {
        return;
      }
      renderLegs();
      updateLegSummary();
      saveLastTrip();
      scheduleSolve();
    });
  }

  function legRowHtml(leg, i, total) {
    const ch = leg.charger || defaultCharger();
    const kind = ch.kind || 'ac';
    const def = E.CHARGER_DEFAULTS[kind] || E.CHARGER_DEFAULTS.ac;
    const price = ch.price == null || ch.price === '' ? def.price : ch.price;
    const power = ch.powerKw == null || ch.powerKw === '' ? def.powerKw : ch.powerKw;
    const dist = Number(leg.distanceKm) || 0;
    const hrs = Number(leg.hours) > 0 ? Number(leg.hours) : dist / 90;
    const avg = hrs > 0 ? dist / hrs : 0;
    const hasCharger = !!ch.enabled;
    const kindLabel = def.label;
    const kindOptions = Object.keys(E.CHARGER_DEFAULTS).map(function (k) {
      return '<option value="' + k + '"' + (k === kind ? ' selected' : '') + '>' + esc(E.CHARGER_DEFAULTS[k].label) + '</option>';
    }).join('');
    const tempVal = leg.tempC == null || leg.tempC === '' ? '' : leg.tempC;
    return '<div class="leg' + (hasCharger ? ' has-charger' : '') + '" data-index="' + i + '">' +
      '<div class="leg-top">' +
        '<span class="leg-no">' + String(i + 1).padStart(2, '0') + '</span>' +
        '<input class="leg-name" data-field="name" type="text" maxlength="40" value="' + esc(leg.name || '') + '" placeholder="第 ' + (i + 1) + ' 段 · 给它起个名字" aria-label="第 ' + (i + 1) + ' 段名称">' +
        '<div class="leg-tools">' +
          '<button type="button" class="icon-btn" data-action="up" title="上移" aria-label="上移第 ' + (i + 1) + ' 段"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
          '<button type="button" class="icon-btn" data-action="down" title="下移" aria-label="下移第 ' + (i + 1) + ' 段"' + (i === total - 1 ? ' disabled' : '') + '>↓</button>' +
          '<button type="button" class="icon-btn danger" data-action="delete" title="删除这一段" aria-label="删除第 ' + (i + 1) + ' 段">✕</button>' +
        '</div>' +
      '</div>' +
      '<div class="leg-grid">' +
        '<label class="field"><span>里程 km</span><input type="number" min="0" step="1" inputmode="decimal" data-field="distanceKm" value="' + (leg.distanceKm == null || leg.distanceKm === '' ? '' : leg.distanceKm) + '"></label>' +
        '<label class="field"><span>行驶时间 h</span><input type="number" min="0" step="0.1" inputmode="decimal" data-field="hours" placeholder="留空按 90 km/h" value="' + (leg.hours == null || leg.hours === '' ? '' : leg.hours) + '"></label>' +
        '<label class="field"><span>此段气温 ℃</span><input type="number" step="1" inputmode="decimal" data-field="tempC" placeholder="同全局" value="' + esc(tempVal) + '"></label>' +
        '<label class="leg-charge-toggle' + (hasCharger ? ' is-on' : '') + '"><input type="checkbox" data-action="toggle-charger"' + (hasCharger ? ' checked' : '') + '><span>到站可充电</span></label>' +
      '</div>' +
      '<div class="charger-panel"' + (hasCharger ? '' : ' hidden') + '>' +
        '<label class="field"><span>充电方式</span><select data-field="charger.kind">' + kindOptions + '</select></label>' +
        '<label class="field"><span>电价 元/kWh</span><input type="number" min="0" step="0.1" inputmode="decimal" data-field="charger.price" value="' + esc(price) + '"></label>' +
        '<label class="field"><span>功率 kW</span><input type="number" min="0.1" step="1" inputmode="decimal" data-field="charger.powerKw" value="' + esc(power) + '"></label>' +
      '</div>' +
      '<div class="leg-foot"><span data-role="speed">均速约 ' + Math.round(avg) + ' km/h</span><span data-role="chargertag">' + (hasCharger ? '到站：' + esc(kindLabel) + ' · ¥' + esc(price) + '/kWh' : '到站：不充电') + '</span></div>' +
    '</div>';
  }

  function renderLegs() {
    const root = $('legs');
    if (!root) return;
    root.innerHTML = state.trip.legs.map(function (leg, i) {
      return legRowHtml(leg, i, state.trip.legs.length);
    }).join('');
  }

  function updateLegFoot(i) {
    const legEl = document.querySelector('#legs .leg[data-index="' + i + '"]');
    if (!legEl) return;
    const leg = state.trip.legs[i];
    const dist = Number(leg.distanceKm) || 0;
    const hasHours = Number(leg.hours) > 0;
    const avg = hasHours ? dist / Number(leg.hours) : dist / 90;
    const speedEl = legEl.querySelector('[data-role="speed"]');
    if (speedEl) speedEl.textContent = '均速约 ' + Math.round(avg) + ' km/h' + (hasHours ? '' : '（按 90 km/h 估）');
    const tag = legEl.querySelector('[data-role="chargertag"]');
    if (tag) {
      const ch = leg.charger || {};
      const def = E.CHARGER_DEFAULTS[ch.kind] || E.CHARGER_DEFAULTS.ac;
      tag.textContent = ch.enabled ? '到站：' + def.label + ' · ¥' + ch.price + '/kWh' : '到站：不充电';
    }
  }

  function updateLegSummary() {
    const legs = state.trip.legs;
    let km = 0, h = 0;
    legs.forEach(function (l) {
      const d = Number(l.distanceKm) || 0;
      km += d;
      h += Number(l.hours) > 0 ? Number(l.hours) : d / 90;
    });
    const el = $('leg-total');
    if (el) el.textContent = '共 ' + legs.length + ' 段 · ' + fmt(km, 0) + ' km · 约 ' + fmt(h, 1) + ' h';
  }

  // ---------- car summary / AC advice ----------
  function basisLabel(b) { return b || '未标注'; }
  function typeLabel(t) { return t === 'EREV' ? '增程' : '插电混动'; }

  function updateCarSummary() {
    const v = getVehicle();
    const cal = getCalib(v.id);
    const ev = cal && cal.evRate ? cal.evRate : v.evKwh100;
    const dep = cal && cal.fuelDepleted ? cal.fuelDepleted : v.fuelDepleted;
    const hold = cal && cal.fuelHold ? cal.fuelHold : v.fuelHoldEst;
    const rangeText = v.evRangeCltc ? fmt(v.evRangeCltc, 0) + ' <em>CLTC km</em>'
      : (v.evRangeWltc ? fmt(v.evRangeWltc, 0) + ' <em>WLTC km</em>' : '—');
    const rangeLabel = v.evRangeCltc ? '纯电续航' : '纯电续航';
    const label = '口径 ' + basisLabel(v.fuelBasis);
    const calibrated = !!(cal && (cal.evRate || cal.fuelDepleted || cal.fuelHold));
    const html = '' +
      '<div class="car-name-row">' +
        '<strong>' + esc(v.brand) + ' · ' + esc(v.series) + '</strong>' +
        '<span class="trim-name">' + esc(v.trim) + '</span>' +
        '<span class="pill soft">' + typeLabel(v.type) + '</span>' +
        (calibrated ? '<span class="pill amber calib-flag">已使用我的校准</span>' : '') +
      '</div>' +
      '<div class="car-metrics">' +
        '<div class="car-metric"><span>电池</span><strong>' + fmt(v.batteryKwh, 1) + '<em>kWh</em></strong></div>' +
        '<div class="car-metric"><span>' + rangeLabel + '</span><strong>' + rangeText + '</strong></div>' +
        '<div class="car-metric"><span>亏电油耗（' + basisLabel(v.fuelBasis) + '）</span><strong>' + fmt(dep, 2) + '<em>L/100km</em></strong></div>' +
        '<div class="car-metric"><span>保电油耗（估）</span><strong>' + fmt(hold, 1) + '<em>L/100km</em></strong></div>' +
        '<div class="car-metric"><span>百公里电耗</span><strong>' + fmt(ev, 1) + '<em>kWh/100km</em></strong></div>' +
        (v.tankL ? '<div class="car-metric"><span>油箱</span><strong>' + fmt(v.tankL, 0) + '<em>L</em></strong></div>' : '') +
        (v.priceWan ? '<div class="car-metric"><span>指导价</span><strong>' + fmt(v.priceWan, 2) + '<em>万</em></strong></div>' : '') +
      '</div>' +
      '<div class="source-line">亏电油耗口径：' + esc(label) + '；保电油耗为模型估算。电耗来源：' +
        (v.evKwhSource === 'official' ? '官方百公里耗电量' : (v.evKwhSource === 'class-median-estimate' ? '同级中位估算' : '按续航估算')) +
        ' · <a href="' + esc(v.sourceUrl) + '" target="_blank" rel="noopener">查看汽车之家原始配置页 ↗</a>' +
      '</div>';
    $('car-summary').innerHTML = html;
  }

  function updateAcAdvice() {
    const el = $('ac-advice');
    if (!el) return;
    const v = getVehicle();
    const temp = Number(state.trip.tempC);
    if (state.trip.tempC == null || state.trip.tempC === '' || !isFinite(temp)) {
      el.innerHTML = '请填写全程气温，模型才能判断是否开空调。';
      return;
    }
    const coolT = state.trip.acCoolThreshold == null || state.trip.acCoolThreshold === '' ? 28 : Number(state.trip.acCoolThreshold);
    const heatT = state.trip.acHeatThreshold == null || state.trip.acHeatThreshold === '' ? 12 : Number(state.trip.acHeatThreshold);
    const c = E.climateFor(temp, state.trip.acMode, state.trip, v, 1, 100);
    let lead;
    if (state.trip.acMode === 'auto') {
      if (c.mode === 'cool') lead = '气温 ' + temp + '℃ ≥ 制冷阈值 ' + coolT + '℃ → 自动制冷';
      else if (c.mode === 'heat') lead = '气温 ' + temp + '℃ ≤ 制热阈值 ' + heatT + '℃ → 自动制热';
      else lead = '气温 ' + temp + '℃ 在 ' + heatT + '–' + coolT + '℃ 之间 → 建议关空调通风';
    } else if (state.trip.acMode === 'off') lead = '已手动关闭空调（低温电池折损仍会计算）';
    else if (state.trip.acMode === 'cool') lead = '已手动设为制冷';
    else lead = '已手动设为制热';
    if (c.on) {
      el.innerHTML = '<strong>' + esc(lead) + '</strong> · 空调平均约 ' + fmt(c.auxKw, 2) + ' kW，按 80 km/h 约 +' + fmt(c.auxKw / 80 * 100, 1) + ' kWh/100km。模型会按每段气温与时长计入。';
    } else {
      el.innerHTML = '<strong>' + esc(lead) + '</strong> · 不额外计空调电耗；模型会按每段气温做电池低温折损。';
    }
  }

  // ---------- solve & render result ----------
  function scheduleSolve() {
    clearTimeout(state.solveTimer);
    state.solveTimer = setTimeout(function () { solveNow(); }, 320);
  }

  function solveNow() {
    clearTimeout(state.solveTimer);
    const vehicle = getVehicle();
    const t = solveTripObject();
    if (!vehicle) return;
    let plan;
    try {
      plan = E.solve(t, vehicle);
    } catch (err) {
      console.error(err);
      renderResultError(['计算出错：' + (err && err.message ? err.message : '未知错误')]);
      return;
    }
    if (!plan.ok) {
      state.plan = null;
      renderResultError(plan.errors || ['当前参数无法计算']);
      return;
    }
    state.plan = plan;
    renderResult(plan, vehicle, t);
  }

  function renderResultError(errors) {
    const list = errors.map(function (e) { return '<li>' + esc(e) + '</li>'; }).join('');
    $('result-panel').innerHTML = '' +
      '<section class="result-empty plan-enter">' +
        '<h2>还差一点信息</h2>' +
        '<p>请检查左边这几项，改好后会自动重新计算：</p>' +
        '<ul class="clean-list" style="margin-top:10px">' + list + '</ul>' +
      '</section>';
  }

  function emptyResultHtml() {
    return '' +
      '<section class="result-empty">' +
        '<svg class="empty-art" viewBox="0 0 88 88" fill="none" aria-hidden="true">' +
          '<circle cx="44" cy="44" r="41" fill="#e9f1ec" stroke="#cfdfd6" stroke-width="1.5"/>' +
          '<path d="M21 60c10-2 10-17 22-20 9-2 11-10 21-15" stroke="#19594c" stroke-width="3" stroke-linecap="round" stroke-dasharray="1 7"/>' +
          '<circle cx="21" cy="60" r="5" fill="#c97922"/>' +
          '<circle cx="64" cy="25" r="5" fill="#19594c"/>' +
          '<path d="M57 59h16M63 51l8 8-8 8" stroke="#7e968c" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' +
        '</svg>' +
        '<h2>给下一段长途，排好电和油。</h2>' +
        '<p>填好左边：选车 → 填出发条件 → 按天或充电点拆段，点「生成规划方案」。</p>' +
        '<ul class="empty-steps">' +
          '<li><b>01</b><span>车型库带出电池、官方亏电油耗与电耗。</span></li>' +
          '<li><b>02</b><span>按气温自动判断开空调；也可手动关闭或强制开。</span></li>' +
          '<li><b>03</b><span>逐段给出纯电 / 智能保电 / 保电 / 充电 / 加油建议。</span></li>' +
        '</ul>' +
      '</section>';
  }

  function modeColor(mode) {
    return mode === 'EV' ? '#2e7d5a' : mode === 'SMART' ? '#c8872c' : mode === 'CHARGE' ? '#6a4d9e' : '#87938e';
  }

  function shortModeLabel(mode) {
    return mode === 'EV' ? '纯电' : mode === 'SMART' ? '智能保电' : mode === 'CHARGE' ? '强制充电' : '保电';
  }

  function svgText(x, y, text, attrs) {
    return '<text x="' + x + '" y="' + y + '" ' + (attrs || '') + '>' + esc(text) + '</text>';
  }

  function renderSocChart(plan, trip, vehicle) {
    const W = 640, H = 262, L = 36, R = 16, T = 16, B = 30;
    const total = Math.max(1, plan.totals.distanceKm);
    const xAt = function (d) { return L + (d / total) * (W - L - R); };
    const yAt = function (s) { return T + (1 - s / 100) * (H - T - B); };
    let s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="电量随里程变化示意图">';
    // grid & y labels
    for (let soc = 0; soc <= 100; soc += 25) {
      const y = yAt(soc);
      s += '<line x1="' + L + '" y1="' + y + '" x2="' + (W - R) + '" y2="' + y + '" stroke="#e5e0d3" stroke-width="1"/>';
      s += svgText(L - 7, y + 3.5, soc + '%', 'text-anchor="end" font-size="10" fill="#8a948e" font-family="Arial"');
    }
    const floor = Number(trip.socFloor);
    if (isFinite(floor) && floor >= 0 && floor <= 100) {
      const y = yAt(floor);
      s += '<line x1="' + L + '" y1="' + y + '" x2="' + (W - R) + '" y2="' + y + '" stroke="#b9ad92" stroke-width="1.3" stroke-dasharray="5 5"/>';
      s += svgText(W - R - 2, y - 5, '安全下限 ' + floor + '%', 'text-anchor="end" font-size="10" fill="#92856d"');
    }
    let dist = 0;
    const stepLabel = Math.max(1, Math.ceil(plan.legs.length / 7));
    plan.legs.forEach(function (leg, i) {
      const x1 = xAt(dist), x2 = xAt(dist + leg.distanceKm);
      const y1 = yAt(leg.startSoc), y2 = yAt(leg.endSoc);
      s += '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="' + modeColor(leg.mode) + '" stroke-width="3.6" stroke-linecap="round"/>';
      s += '<circle cx="' + x2.toFixed(1) + '" cy="' + y2.toFixed(1) + '" r="4" fill="#fffdf7" stroke="' + modeColor(leg.mode) + '" stroke-width="2.3"><title>' + esc(leg.name + '：SOC ' + leg.startSoc + '% → ' + leg.endSoc + '%') + '</title></circle>';
      if (i % stepLabel === 0) {
        const cx = (x1 + x2) / 2;
        s += svgText(cx, H - 9, String(i + 1).padStart(2, '0'), 'text-anchor="middle" font-size="10" fill="#8a948e" font-family="Arial"');
      }
      if (leg.chargeAfter) {
        const xc = x2, yTo = yAt(leg.chargeAfter.toSoc);
        s += '<line x1="' + xc.toFixed(1) + '" y1="' + y2.toFixed(1) + '" x2="' + xc.toFixed(1) + '" y2="' + yTo.toFixed(1) + '" stroke="#6f97c7" stroke-width="2" stroke-dasharray="3 4"/>';
        s += '<circle cx="' + xc.toFixed(1) + '" cy="' + yTo.toFixed(1) + '" r="3.6" fill="#6f97c7"/>';
        const label = '充至 ' + leg.chargeAfter.toSoc + '%';
        const anchor = xc > W - 80 ? 'end' : 'start';
        s += svgText(xc + (anchor === 'end' ? -6 : 6), yTo - 8, label, 'text-anchor="' + anchor + '" font-size="10.2" fill="#4e6f92" font-weight="600"');
      }
      dist += leg.distanceKm;
    });
    s += '</svg>';

    const used = {};
    plan.legs.forEach(function (leg) { used[leg.mode] = true; });
    let legend = '';
    ['EV', 'SMART', 'HOLD', 'CHARGE'].forEach(function (m) {
      if (used[m]) legend += '<span class="legend-item"><i class="legend-swatch" style="background:' + modeColor(m) + '"></i>' + shortModeLabel(m) + '</span>';
    });
    if (plan.charges.length) legend += '<span class="legend-item"><i class="legend-swatch dash"></i>到站充电（竖虚线）</span>';
    legend += '<span class="legend-item">横轴：累计里程 · 纵轴：SOC</span>';
    return '<div class="chart-wrap">' + s + '</div><div class="chart-legend">' + legend + '</div>';
  }

  function timeText(min) {
    if (min >= 60) return Math.floor(min / 60) + ' 小时 ' + (min % 60) + ' 分';
    return min + ' 分钟';
  }

  function chargeBlockHtml(ch) {
    if (!ch) return '';
    const isDc = ch.kind === 'dc';
    const cls = isDc ? '' : ' ac';
    const label = isDc ? '公共快充' : (ch.kind === 'home' ? '家充 / 慢充' : '目的地慢充');
    const extra = ch.timeCost > 0 ? ' + 等待价值 ¥' + fmtInt(ch.timeCost) : '';
    return '<div class="charge-block' + cls + '">' +
      '<strong>到站充电：SOC ' + ch.fromSoc + '% → ' + ch.toSoc + '%</strong>' +
      ' · 充入电池 ' + fmt(ch.addBattKwh, 1) + ' kWh（电网约 ' + fmt(ch.gridKwh, 1) + ' kWh） · 约 ¥' + fmtInt(ch.cost) + extra +
      '<div class="charge-meta">' + label + ' ' + fmt(ch.powerKw, 0) + ' kW · 约 ' + timeText(ch.timeMin) +
      ' · 电价 ¥' + fmt(ch.price, 2) + '/kWh' + (isDc ? '' : ' · 适合过夜/长时间停留') + '</div>' +
    '</div>';
  }

  function legWhyHtml(leg, vehicle) {
    const kwh = leg.batteryUsedKwh;
    if (leg.mode === 'EV') {
      return '这一段只用电：预计消耗 ' + fmt(kwh, 1) + ' kWh，SOC 从 ' + leg.startSoc + '% 到 ' + leg.endSoc + '%。在车机上选「纯电优先」或 EV；若电量不足，车机会自动切回混动。';
    }
    if (leg.mode === 'SMART') {
      return '本段把电量从 ' + leg.startSoc + '% 用到 ' + leg.endSoc + '%，其余 ' + fmt(leg.fuelL, 1) + ' L 油由发动机承担；建议设「纯电优先 / 智能保电」，让 SOC 缓慢降到目标 ' + leg.endSoc + '% 左右，再让发动机保持电量。';
    }
    if (leg.mode === 'HOLD') {
      return '本段建议把 SOC 保持在约 ' + leg.endSoc + '%：选「智能保电」或「强制保电」并设目标 ' + leg.endSoc + '%；这段主要烧油（约 ' + fmt(leg.fuelL, 1) + ' L），把电留给后面的路段。';
    }
    const chargeKwh = Math.max(0, (leg.endSoc - leg.startSoc) / 100 * vehicle.batteryKwh);
    return '本段用油把电量从 ' + leg.startSoc + '% 充到 ' + leg.endSoc + '%（约 ' + fmt(chargeKwh, 1) + ' kWh）；选「强制保电」目标 ' + leg.endSoc + '%。这会多耗约 ' + fmt(leg.fuelL, 1) + ' L 油，只在需要为后面硬留电时用。';
  }

  function renderResult(plan, vehicle, trip) {
    const tot = plan.totals;
    const saving = plan.baseline ? plan.baseline.savings : 0;
    let saveLine;
    if (saving >= 1) saveLine = '比「全程不充电」少花 ¥' + fmtInt(saving);
    else if (saving <= -1) saveLine = '比「全程不充电」多花 ¥' + fmtInt(-saving);
    else saveLine = '与「全程不充电」花费相当';
    const costParts = '燃油 ¥' + fmtInt(tot.fuelCost) + ' · 途中充电 ¥' + fmtInt(tot.chargeCost) +
      (tot.timeCost > 0 ? ' · 等待价值 ¥' + fmtInt(tot.timeCost) : '') +
      (tot.restoreCost >= 0 ? ' · 到站补电 ¥' + fmtInt(tot.restoreCost) : ' · 余电折价 −¥' + fmtInt(-tot.restoreCost));
    let restoreLine;
    if (tot.restoreKwh > 0.05) {
      restoreLine = '到站后补电 ' + fmt(tot.restoreKwh, 1) + ' kWh，把电量补回出发的 ' + tot.startSoc + '%（约 ¥' + fmtInt(tot.restoreCost) + '）';
    } else if (tot.restoreKwh < -0.05) {
      restoreLine = '到站电量高于出发 ' + fmt(-tot.restoreKwh, 1) + ' kWh，按同价折回 −¥' + fmtInt(-tot.restoreCost);
    } else {
      restoreLine = '到站电量与出发相同';
    }

    const insights = (plan.insight || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('');

    let steps = '';
    plan.legs.forEach(function (leg, i) {
      const climateText = leg.climate.on
        ? (leg.tempC + '℃ · ' + (leg.climate.mode === 'cool' ? '制冷' : '制热') + ' · 空调约 ' + fmt(leg.climate.auxKw, 1) + ' kW')
        : (leg.tempC + '℃ · 空调关闭');
      steps += '' +
        '<article class="step-card">' +
          '<div class="step-head">' +
            '<span class="step-num">' + String(i + 1).padStart(2, '0') + '</span>' +
            '<h4>' + esc(leg.name) + '</h4>' +
            '<span class="mode-badge mode-' + leg.mode + '">' + esc(leg.modeLabel) + '</span>' +
          '</div>' +
          '<div class="step-flow">' +
            '<span class="soc-chip">' + leg.startSoc + '<small>%</small></span><span class="soc-arrow">→</span><span class="soc-chip">' + leg.endSoc + '<small>%</small></span>' +
            '<span class="climate-tag" title="' + esc(leg.climate.reason) + '">🌡 ' + esc(climateText) + '</span>' +
          '</div>' +
          '<div class="step-metrics">' +
            '<span>里程<b>' + fmt(leg.distanceKm, 0) + '</b> km</span>' +
            '<span>均速<b>' + leg.avgSpeed + '</b> km/h</span>' +
            '<span>耗油<b>' + fmt(leg.fuelL, 1) + '</b> L</span>' +
            '<span>电耗<b>' + fmt(leg.evKwhPer100, 1) + '</b> kWh/100km</span>' +
            '<span>保电油耗<b>' + fmt(leg.fuelHoldPer100, 1) + '</b> L/100km</span>' +
          '</div>' +
          '<p class="step-why">' + esc(legWhyHtml(leg, vehicle)) + '</p>' +
          chargeBlockHtml(leg.chargeAfter) +
        '</article>';
    });

    let fuelLines = '';
    plan.fuelPlan.events.forEach(function (ev) {
      fuelLines += '<div class="fuel-item"><span><strong>' + esc(ev.label) + '</strong>：' + esc(ev.note) + '</span></div>';
    });
    let fuelSummary;
    if (!plan.fuelPlan.events.length) {
      fuelSummary = '按出发油量 ' + fmt(plan.fuelPlan.startFuelL, 0) + ' L 足够：到终点约剩 ' + fmt(plan.fuelPlan.endFuelL, 1) + ' L（已按 ' + fmt(plan.fuelPlan.reserveL, 1) + ' L 安全余量检查）。';
    } else {
      fuelSummary = '全程预计耗油 ' + fmt(tot.fuelL, 1) + ' L，油箱约 ' + fmt(plan.fuelPlan.tankL, 0) + ' L，保留约 ' + fmt(plan.fuelPlan.reserveL, 1) + ' L 余量后给出以上加油建议。';
    }

    const settingItems = plan.legs.map(function (leg) {
      let text;
      if (leg.mode === 'EV') text = '<b>' + esc(leg.name) + '</b>：纯电优先（本段不启动发动机）';
      else if (leg.mode === 'SMART') text = '<b>' + esc(leg.name) + '</b>：电量从 ' + leg.startSoc + '% 降到 ' + leg.endSoc + '%——选智能保电 / 纯电优先，目标约 ' + leg.endSoc + '%';
      else if (leg.mode === 'HOLD') text = '<b>' + esc(leg.name) + '</b>：保电，SOC 目标 ' + leg.endSoc + '%';
      else text = '<b>' + esc(leg.name) + '</b>：强制保电，SOC 目标 ' + leg.endSoc + '%（用油行车充电）';
      if (leg.chargeAfter) {
        text += '；到站后充到 ' + leg.chargeAfter.toSoc + '%（' + (leg.chargeAfter.kind === 'dc' ? '快充' : '慢充') + '约 ' + timeText(leg.chargeAfter.timeMin) + '）';
      }
      return '<li>' + text + '</li>';
    }).join('');

    $('result-panel').innerHTML = '' +
      '<section class="result-summary plan-enter">' +
        '<div class="rs-top">' +
          '<div>' +
            '<p class="rs-kicker">推荐方案 · ' + esc(trip.name || '未命名路书') + '</p>' +
            '<div class="rs-cost"><span class="cny">¥</span><strong>' + fmtInt(tot.cost) + '</strong><small>预计总花费</small></div>' +
            '<p class="rs-sub">' + costParts + ' · ' + saveLine + '</p>' +
          '</div>' +
          '<div class="rs-end"><span>到站电量</span><strong>' + tot.finalSoc + '<em>%</em></strong><small>出发 ' + tot.startSoc + '%</small></div>' +
        '</div>' +
        '<div class="rs-metrics">' +
          '<div class="rs-metric"><span>全程</span><strong>' + fmt(tot.distanceKm, 0) + '<em>km</em></strong></div>' +
          '<div class="rs-metric"><span>耗油</span><strong>' + fmt(tot.fuelL, 1) + '<em>L</em></strong></div>' +
          '<div class="rs-metric"><span>充电</span><strong>' + fmt(tot.gridKwh, 1) + '<em>kWh · ' + tot.chargeStops + ' 次</em></strong></div>' +
          '<div class="rs-metric"><span>行驶用时</span><strong>' + fmt(tot.hours, 1) + '<em>h</em></strong></div>' +
        '</div>' +
        '<p class="rs-restore">费用口径 · 终点油量电量恢复到出发时：' + esc(restoreLine) + '；油费按全程耗油补回。</p>' +
      '</section>' +
      '<section class="card result-card plan-enter">' +
        '<div class="card-head"><h3>电量一路怎么走</h3><span class="small-note">SOC（%）</span></div>' +
        renderSocChart(plan, trip, vehicle) +
      '</section>' +
      '<section class="card result-card plan-enter">' +
        '<h3>先看结论</h3>' +
        '<ul class="insight-list">' + insights + '</ul>' +
      '</section>' +
      '<div class="steps-heading"><h2>逐段怎么开</h2><span class="small-note">点的颜色＝模式；竖虚线＝到站充电</span></div>' +
      steps +
      '<section class="card result-card plan-enter">' +
        '<h3>加油计划</h3>' +
        (fuelLines ? '<div class="fuel-list">' + fuelLines + '</div>' : '') +
        '<p class="fuel-summary">' + esc(fuelSummary) + '</p>' +
      '</section>' +
      '<section class="card result-card plan-enter">' +
        '<h3>到车上，照着设</h3>' +
        '<ol class="settings-list">' + settingItems + '</ol>' +
        '<p class="mode-caveat">功能名称因品牌而异：常见的有「智能保电 / 强制保电」「纯电优先 / 燃油优先 / 强制发电」等。请选最接近的模式并设置目标 SOC；若不能设 SOC，就把建议当作「大概把电量留到多少」的参考。最终以随车手册为准。</p>' +
      '</section>' +
      '<div class="result-foot-actions">' +
        '<button type="button" class="btn ghost" id="btn-print-plan">打印 / 存为 PDF</button>' +
        '<button type="button" class="btn ghost" id="btn-copy-plan">复制摘要</button>' +
      '</div>' +
      '<p class="result-meta">数据日期 ' + esc(DATA.meta.dataDate) + ' · 车型参数来自汽车之家配置页 · 保电油耗为估算，可在「手动校准」里改写 · 所有计算在本机完成。</p>';

    $('btn-print-plan').addEventListener('click', function () { window.print(); });
    $('btn-copy-plan').addEventListener('click', function () { copyPlanSummary(plan, trip, vehicle); });
  }

  function planToText(plan, trip, vehicle) {
    const tot = plan.totals;
    const lines = [];
    lines.push('【混动路书】' + (trip.name || '未命名路书'));
    lines.push(vehicle.brand + ' ' + vehicle.series + ' · ' + vehicle.trim);
    lines.push('全程 ' + fmt(tot.distanceKm, 0) + ' km，预计花费 ¥' + fmtInt(tot.cost) + '（燃油 ¥' + fmtInt(tot.fuelCost) + '，途中充电 ¥' + fmtInt(tot.chargeCost) + '，到站补电 ¥' + fmtInt(tot.restoreCost) + '；已按终点油量电量恢复到出发时计），到站电量 ' + tot.finalSoc + '%。');
    if (tot.restoreKwh > 0.05) {
      lines.push('到站后补电 ' + fmt(tot.restoreKwh, 1) + ' kWh（约 ¥' + fmtInt(tot.restoreCost) + '，按 ¥' + tot.restorePrice + '/kWh、10% 慢充损耗），把电量补回出发的 ' + tot.startSoc + '%；油费已按全程耗油补回。');
    } else if (tot.restoreKwh < -0.05) {
      lines.push('到站电量比出发多 ' + fmt(-tot.restoreKwh, 1) + ' kWh，按 ¥' + tot.restorePrice + '/kWh 折价 −¥' + fmtInt(-tot.restoreCost) + ' 已从总费用扣除。');
    }
    lines.push('');
    plan.legs.forEach(function (l, i) {
      lines.push((i + 1) + '. ' + l.name + '（' + fmt(l.distanceKm, 0) + ' km，均速 ' + l.avgSpeed + ' km/h）');
      lines.push('   SOC ' + l.startSoc + '% → ' + l.endSoc + '%，' + l.modeLabel + '，耗油 ' + fmt(l.fuelL, 1) + ' L。');
      if (l.chargeAfter) {
        lines.push('   到站充电：SOC ' + l.chargeAfter.fromSoc + '% → ' + l.chargeAfter.toSoc + '%，充入 ' + fmt(l.chargeAfter.addBattKwh, 1) + ' kWh，约 ¥' + fmtInt(l.chargeAfter.cost) + '，' + timeText(l.chargeAfter.timeMin) + '。');
      }
    });
    if (plan.fuelPlan.events.length) {
      lines.push('');
      lines.push('加油建议：');
      plan.fuelPlan.events.forEach(function (ev) { lines.push('- ' + ev.label + '：' + ev.note); });
    }
    lines.push('');
    lines.push('（估算，仅供规划参考；以车机与随车手册为准。）');
    return lines.join('\n');
  }

  function copyPlanSummary(plan, trip, vehicle) {
    const text = planToText(plan, trip, vehicle);
    function fallback() {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta);
      toast(ok ? '摘要已复制' : '复制失败，请手动选择文本');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('摘要已复制'); }, fallback);
    } else fallback();
  }

  // ---------- trip actions (sample / reset / save / export) ----------
  function doLoadSample() {
    state.trip = normalizeTrip(sampleTrip());
    syncControlsFromTrip();
    solveNow();
    toast('已载入示例行程：宋PLUS DM-i，皖浙 3 日');
  }

  function doResetTrip() {
    if (!confirm('清空当前行程，回到一段 200 km 的新路书？')) return;
    state.trip = normalizeTrip(blankTrip());
    syncControlsFromTrip();
    solveNow();
    toast('已重置为一份新路书');
  }

  function saveTrip() {
    let name = String(state.trip.name || '').trim();
    if (!name) {
      name = '未命名路书 · ' + today();
      state.trip.name = name;
      $('f-name').value = name;
    }
    const list = state.savedTrips;
    let item = list.find(function (x) { return x.id === state.trip.id; });
    const copy = clone(state.trip);
    if (!item) {
      const id = uid();
      copy.id = id;
      state.trip.id = id;
      item = { id: id, name: name, savedAt: new Date().toISOString(), trip: copy };
      list.push(item);
    } else {
      item.name = name;
      item.savedAt = new Date().toISOString();
      item.trip = copy;
    }
    if (!store.set(KEYS.trips, list)) { toast('本地存储不可用，保存失败'); return; }
    saveLastTrip();
    updateSavedSelect();
    $('saved-select').value = item.id;
    toast('路书已保存：「' + name + '」');
  }

  function exportTripJson() {
    const data = clone(state.trip);
    delete data.id;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    const safe = String(state.trip.name || 'roadbook').replace(/[\\/:*?"<>|]/g, '_');
    a.href = URL.createObjectURL(blob);
    a.download = safe + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    toast('已导出 JSON（可重新粘贴到任何文本编辑器查看）');
  }

  function updateSavedSelect() {
    const sel = $('saved-select');
    if (!sel) return;
    const list = state.savedTrips.slice().sort(function (a, b) {
      return String(b.savedAt || '').localeCompare(String(a.savedAt || ''));
    });
    sel.innerHTML = '<option value="">' + (list.length ? '— 选择已存路书 —' : '— 暂无 —') + '</option>' + list.map(function (x) {
      const d = x.savedAt ? new Date(x.savedAt).toLocaleDateString('zh-CN') : '';
      return '<option value="' + esc(x.id) + '">' + esc(x.name) + (d ? ' · ' + esc(d) : '') + '</option>';
    }).join('');
    if (state.trip.id && list.some(function (x) { return x.id === state.trip.id; })) sel.value = state.trip.id;
  }

  function openSavedTrip() {
    const id = $('saved-select').value;
    if (!id) { toast('先在右边选一份已存路书'); return; }
    const item = state.savedTrips.find(function (x) { return x.id === id; });
    if (!item) { toast('找不到这份路书'); return; }
    state.trip = normalizeTrip(clone(item.trip));
    state.trip.id = item.id;
    syncControlsFromTrip();
    solveNow();
    switchView('planner');
    toast('已打开「' + item.name + '」');
  }

  function deleteSavedTrip() {
    const id = $('saved-select').value;
    if (!id) { toast('先选一份要删除的已存路书'); return; }
    const item = state.savedTrips.find(function (x) { return x.id === id; });
    if (!item) return;
    if (!confirm('删除已存路书「' + item.name + '」？此操作不可恢复。')) return;
    state.savedTrips = state.savedTrips.filter(function (x) { return x.id !== id; });
    store.set(KEYS.trips, state.savedTrips);
    if (state.trip.id === id) delete state.trip.id;
    updateSavedSelect();
    toast('已删除');
  }

  function initTripActions() {
    $('btn-load-sample').addEventListener('click', doLoadSample);
    $('btn-reset-trip').addEventListener('click', doResetTrip);
    $('btn-save-trip').addEventListener('click', saveTrip);
    $('btn-export-trip').addEventListener('click', exportTripJson);
    $('btn-open-saved').addEventListener('click', openSavedTrip);
    $('btn-delete-saved').addEventListener('click', deleteSavedTrip);
  }

  // ---------- garage ----------
  function filteredVehicles() {
    const g = state.garage;
    const q = g.query.trim().toLowerCase();
    let rows = VEHICLES.filter(function (v) {
      if (g.type && v.type !== g.type) return false;
      if (g.brand && v.brand !== g.brand) return false;
      if (g.cls && v.class !== g.cls) return false;
      if (q) {
        const hay = [v.brand, v.series, v.trim, v.fullName, v.class, v.engine].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
    rows.sort(function (a, b) {
      if (g.sort === 'price') return (a.priceWan || 999) - (b.priceWan || 999);
      if (g.sort === 'battery') return (b.batteryKwh || 0) - (a.batteryKwh || 0);
      if (g.sort === 'fuel') return (a.fuelDepleted || 99) - (b.fuelDepleted || 99);
      return String(a.brand).localeCompare(String(b.brand), 'zh-Hans-CN') ||
        String(a.series).localeCompare(String(b.series), 'zh-Hans-CN') ||
        (a.priceWan || 0) - (b.priceWan || 0);
    });
    return rows;
  }

  function garageRowHtml(v) {
    const basis = v.fuelBasis || '未标注';
    const rangeLabel = v.evRangeCltc ? fmt(v.evRangeCltc, 0) + '<em>CLTC</em>'
      : (v.evRangeWltc ? fmt(v.evRangeWltc, 0) + '<em>WLTC</em>' : '—');
    const type = v.type === 'EREV' ? '增程' : '插混';
    return '<tr>' +
      '<td class="car-cell"><strong>' + esc(v.series) + '</strong><span>' + esc(v.brand) + (v.class ? ' · ' + esc(v.class) : '') + '</span></td>' +
      '<td class="trim-cell">' + esc(v.trim) + '</td>' +
      '<td class="type-cell" data-label="类型"><span class="type-tag ' + v.type + '">' + type + '</span></td>' +
      '<td class="num" data-label="电池 kWh">' + fmt(v.batteryKwh, 1) + '</td>' +
      '<td class="num" data-label="纯电续航 km">' + rangeLabel + '</td>' +
      '<td class="num" data-label="亏电油耗 L/100km">' + fmt(v.fuelDepleted, 2) + '<em>' + esc(basis) + '</em></td>' +
      '<td class="num" data-label="保电油耗 L/100km（估）">' + fmt(v.fuelHoldEst, 1) + '<em>估算</em></td>' +
      '<td class="num" data-label="指导价 万元">' + (v.priceWan ? fmt(v.priceWan, 2) : '—') + '</td>' +
      '<td class="actions-cell"><button type="button" class="use-btn" data-use-id="' + esc(v.id) + '">选用</button>' +
        '<a class="src-link" href="' + esc(v.sourceUrl) + '" target="_blank" rel="noopener" title="查看汽车之家原始配置页">↗</a></td>' +
    '</tr>';
  }

  function renderGarage() {
    const rows = filteredVehicles();
    const g = state.garage;
    const per = g.perPage;
    const shown = rows.slice(0, g.page * per);
    $('garage-rows').innerHTML = shown.map(garageRowHtml).join('');
    $('garage-empty').hidden = rows.length > 0;
    $('garage-count').textContent = '筛选结果 ' + rows.length.toLocaleString('zh-CN') + ' 个版本' +
      (rows.length ? ' · 已显示 ' + shown.length.toLocaleString('zh-CN') : '');
    const more = $('garage-more');
    if (rows.length > shown.length) {
      more.hidden = false;
      more.textContent = '加载更多（还有 ' + (rows.length - shown.length).toLocaleString('zh-CN') + ' 条）';
    } else {
      more.hidden = true;
    }
  }

  function initGarageEvents() {
    let qTimer = null;
    $('gq').addEventListener('input', function (e) {
      clearTimeout(qTimer);
      qTimer = setTimeout(function () {
        state.garage.query = e.target.value;
        state.garage.page = 1;
        renderGarage();
      }, 180);
    });
    ['g-type', 'g-brand', 'g-class', 'g-sort'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        state.garage.type = $('g-type').value;
        state.garage.brand = $('g-brand').value;
        state.garage.cls = $('g-class').value;
        state.garage.sort = $('g-sort').value;
        state.garage.page = 1;
        renderGarage();
      });
    });
    $('garage-more').addEventListener('click', function () {
      state.garage.page += 1;
      renderGarage();
    });
    $('garage-rows').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-use-id]');
      if (!btn) return;
      const id = btn.dataset.useId;
      if (!vehicleById.has(id)) return;
      state.trip.vehicleId = id;
      syncVehicleSelects(getVehicle());
      updateCarSummary();
      renderCalibView();
      updateAcAdvice();
      saveLastTrip();
      switchView('planner');
      solveNow();
      toast('已选用：' + getVehicle().series + ' · ' + getVehicle().trim);
    });
  }

  function updateGarageStats() {
    const c = DATA.meta.counts;
    $('garage-stats').innerHTML = '' +
      '<span class="stat-chip"><b>' + c.brands + '</b>家厂商</span>' +
      '<span class="stat-chip"><b>' + c.series + '</b>个车系</span>' +
      '<span class="stat-chip"><b>' + c.trims.toLocaleString('zh-CN') + '</b>个版本</span>' +
      '<span class="stat-chip"><b>' + c.phev.toLocaleString('zh-CN') + '</b>插混</span>' +
      '<span class="stat-chip"><b>' + c.erev.toLocaleString('zh-CN') + '</b>增程</span>' +
      '<span class="stat-chip">数据日期 ' + esc(DATA.meta.dataDate) + '</span>';
  }

  // ---------- calibration ----------
  function renderCalibView() {
    const v = getVehicle();
    if (!v) return;
    const cal = getCalib(v.id);
    $('cal-vehicle-name').textContent = v.brand + ' · ' + v.series + ' · ' + v.trim;
    $('cal-base-row').innerHTML = '' +
      '<div class="car-metric"><span>官方电耗</span><strong>' + fmt(v.evKwh100, 1) + '<em>kWh/100km</em></strong></div>' +
      '<div class="car-metric"><span>官方亏电油耗（' + esc(basisLabel(v.fuelBasis)) + '）</span><strong>' + fmt(v.fuelDepleted, 2) + '<em>L/100km</em></strong></div>' +
      '<div class="car-metric"><span>估算保电油耗</span><strong>' + fmt(v.fuelHoldEst, 1) + '<em>L/100km</em></strong></div>';
    $('cal-ph-ev').textContent = '官方 ' + fmt(v.evKwh100, 1);
    $('cal-ph-dep').textContent = '官方 ' + fmt(v.fuelDepleted, 2);
    $('cal-ph-hold').textContent = '估算 ' + fmt(v.fuelHoldEst, 1);
    $('cal-ev').value = cal && cal.evRate != null ? cal.evRate : '';
    $('cal-fuel').value = cal && cal.fuelDepleted != null ? cal.fuelDepleted : '';
    $('cal-hold').value = cal && cal.fuelHold != null ? cal.fuelHold : '';
    $('cal-note').value = cal && cal.note ? cal.note : '';
    const anyCal = !!(cal && (cal.evRate || cal.fuelDepleted || cal.fuelHold));
    $('cal-summary').textContent = anyCal
      ? '已启用校准：你的数值会覆盖左侧官方/估算值参与规划（更新于 ' + new Date(cal.updatedAt).toLocaleString('zh-CN') + '）。'
      : '当前使用官方电耗、官方亏电油耗与估算保电油耗。留下空白表示继续用默认值。';
    renderCalibList();
  }

  function renderCalibList() {
    const box = $('calib-list');
    if (!box) return;
    const entries = Object.keys(state.calibrations).map(function (id) {
      return { id: id, rec: state.calibrations[id], v: vehicleById.get(id) };
    }).filter(function (x) { return x.v; });
    if (!entries.length) {
      box.innerHTML = '<p class="hint">还没有校准记录。在上方填入数值并保存后，会出现在这里。</p>';
      return;
    }
    box.innerHTML = entries.map(function (x) {
      const c = x.rec;
      const parts = [];
      if (c.evRate != null) parts.push('电耗 ' + c.evRate);
      if (c.fuelDepleted != null) parts.push('亏电 ' + c.fuelDepleted);
      if (c.fuelHold != null) parts.push('保电 ' + c.fuelHold);
      return '<div class="calib-item">' +
        '<strong>' + esc(x.v.series) + '</strong>' +
        '<span>' + esc(x.v.trim) + '</span>' +
        '<span class="calib-values">' + esc(parts.join(' · ')) + (c.note ? ' · ' + esc(c.note) : '') + '</span>' +
        '<span class="small-note">' + esc(c.updatedAt ? new Date(c.updatedAt).toLocaleDateString('zh-CN') : '') + '</span>' +
        '<button type="button" class="link-btn danger-link" data-cal-remove="' + esc(x.id) + '">移除</button>' +
      '</div>';
    }).join('');
  }

  function readOptionalNumber(el) {
    if (el.value === '') return null;
    const n = Number(el.value);
    return isFinite(n) ? n : NaN;
  }

  function saveCalibration() {
    const v = getVehicle();
    const ev = readOptionalNumber($('cal-ev'));
    const dep = readOptionalNumber($('cal-fuel'));
    const hold = readOptionalNumber($('cal-hold'));
    if ([ev, dep, hold].some(function (x) { return x !== null && (!(x > 0)); })) {
      toast('校准值必须大于 0，或留空');
      return;
    }
    if (ev === null && dep === null && hold === null) {
      const had = !!state.calibrations[v.id];
      delete state.calibrations[v.id];
      store.set(KEYS.calib, state.calibrations);
      updateCarSummary();
      solveNow();
      renderCalibView();
      toast(had ? '已恢复官方/估算值' : '没有填写数值；仍使用官方/估算值');
      return;
    }
    state.calibrations[v.id] = {
      evRate: ev,
      fuelDepleted: dep,
      fuelHold: hold,
      note: $('cal-note').value.trim().slice(0, 80),
      updatedAt: new Date().toISOString()
    };
    store.set(KEYS.calib, state.calibrations);
    updateCarSummary();
    solveNow();
    renderCalibView();
    toast('已保存校准：之后的规划会用你的数值');
  }

  function resetCalibration() {
    const v = getVehicle();
    if (state.calibrations[v.id]) {
      delete state.calibrations[v.id];
      store.set(KEYS.calib, state.calibrations);
      updateCarSummary();
      solveNow();
      renderCalibView();
      toast('已恢复官方/估算值');
    } else {
      $('cal-ev').value = ''; $('cal-fuel').value = ''; $('cal-hold').value = ''; $('cal-note').value = '';
      toast('本车没有保存校准');
    }
  }

  function doCalc() {
    const d = Number($('calc-distance').value);
    const f = Number($('calc-fuel').value);
    const k = Number($('calc-kwh').value);
    const out = $('calc-result');
    if (!(d > 0)) { toast('请先填大于 0 的实测里程'); return; }
    const parts = [];
    let filled = false;
    if ($('calc-fuel').value !== '' && f > 0) {
      const fr = f / d * 100;
      $('cal-fuel').value = fr.toFixed(1);
      parts.push('油耗 ' + fr.toFixed(1) + ' L/100km');
      filled = true;
    }
    if ($('calc-kwh').value !== '' && k > 0) {
      const er = k / d * 100;
      $('cal-ev').value = er.toFixed(1);
      parts.push('电耗 ' + er.toFixed(1) + ' kWh/100km');
      filled = true;
    }
    if (!filled) { out.textContent = '请至少填一项：加油量或充电量。'; return; }
    out.textContent = '折算并填入：' + parts.join(' · ');
    toast('已填入上方输入框——请确认工况后再点「保存我的校准」');
  }

  function initCalibEvents() {
    $('btn-cal-save').addEventListener('click', saveCalibration);
    $('btn-cal-reset').addEventListener('click', resetCalibration);
    $('btn-calc').addEventListener('click', doCalc);
    $('calib-list').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-cal-remove]');
      if (!btn) return;
      const id = btn.dataset.calRemove;
      if (!state.calibrations[id]) return;
      delete state.calibrations[id];
      store.set(KEYS.calib, state.calibrations);
      if (state.trip.vehicleId === id) updateCarSummary();
      renderCalibView();
      solveNow();
      toast('已移除这条校准');
    });
  }

  // ---------- static stats & boot ----------
  function updateHeroStats() {
    const c = DATA.meta.counts;
    $('hero-stats').textContent = c.brands + ' 家厂商 · ' + c.series + ' 个车系 · ' + c.trims.toLocaleString('zh-CN') +
      ' 个版本 · 数据日期 ' + DATA.meta.dataDate;
  }

  function init() {
    state.calibrations = store.get(KEYS.calib, {}) || {};
    state.savedTrips = store.get(KEYS.trips, []) || [];
    const last = store.get(KEYS.last, null);
    state.trip = normalizeTrip(last && last.legs ? last : sampleTrip());

    fillBrandOptions();
    updateHeroStats();
    updateGarageStats();
    initTabs();
    initPlannerEvents();
    initTripActions();
    initGarageEvents();
    initCalibEvents();
    syncControlsFromTrip();
    renderGarage();
    renderCalibView();
    updateSavedSelect();
    solveNow();
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js').catch(function () { /* file:// 或隐私模式下忽略 */ });
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
