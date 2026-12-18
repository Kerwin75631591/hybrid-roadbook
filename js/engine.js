/* 混动路书 · 能耗与补能规划引擎
 * 纯函数、无依赖；浏览器 global.RoadbookEngine / Node module.exports 双用。
 * 说明：这是工程近似模型，不是厂商标定；官方数据与假设均在 docs/算法与数据说明 中说明。
 */
(function (global) {
  'use strict';

  const SOC_MIN = 1;
  const SOC_MAX = 100;

  const STYLE = {
    eco: { ev: 0.93, fuel: 0.92, label: '温和' },
    normal: { ev: 1.0, fuel: 1.0, label: '标准' },
    sport: { ev: 1.12, fuel: 1.18, label: '激烈' }
  };

  const DEFAULTS = {
    tempC: 15,
    startSoc: 70,
    startFuelL: 30,
    acMode: 'auto',
    acCoolThreshold: 28,
    acHeatThreshold: 12,
    socFloor: 15,
    chargeCap: 85,
    fuelPrice: 7.8,
    restoreElecPrice: 0.55,
    timeValuePerHour: 0,
    driveStyle: 'normal',
    defaultSpeed: 90
  };

  const CHARGER_DEFAULTS = {
    home: { label: '家充 / 慢充', price: 0.55, powerKw: 7, loss: 0.10 },
    ac: { label: '目的地慢充', price: 0.80, powerKw: 7, loss: 0.10 },
    dc: { label: '公共快充', price: 1.50, powerKw: 60, loss: 0.08 }
  };

  function round(n, d) {
    const p = Math.pow(10, d == null ? 1 : d);
    return Math.round((n + Number.EPSILON) * p) / p;
  }

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }

  // 折线插值（points: [[x, y], ...]，按 x 升序）
  function interp(x, points) {
    if (x <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (x <= b[0]) {
        const k = (x - a[0]) / (b[0] - a[0]);
        return a[1] + (b[1] - a[1]) * k;
      }
    }
    return points[points.length - 1][1];
  }

  function sizeClass(vehicle) {
    const c = (vehicle && vehicle.class) || '';
    if (c.indexOf('MPV') >= 0) return 'MPV';
    if (c.indexOf('皮卡') >= 0) return 'pickup';
    if (c.indexOf('跑车') >= 0) return 'sport';
    if (c.indexOf('SUV') >= 0) return 'SUV';
    if (c.indexOf('微卡') >= 0 || c.indexOf('微面') >= 0) return 'van';
    return 'sedan';
  }

  function hvacSizeFactor(vehicle) {
    switch (sizeClass(vehicle)) {
      case 'MPV': return 1.22;
      case 'pickup': return 1.15;
      case 'sport': return 0.95;
      case 'SUV': return 1.08;
      case 'van': return 1.0;
      default: return 1.0;
    }
  }

  /**
   * 温度 → 空调建议。
   * acMode: 'auto' | 'off' | 'cool' | 'heat'
   */
  function climateFor(tempC, acMode, trip, vehicle, hours, distanceKm) {
    const cool = trip.acCoolThreshold == null ? DEFAULTS.acCoolThreshold : trip.acCoolThreshold;
    const heat = trip.acHeatThreshold == null ? DEFAULTS.acHeatThreshold : trip.acHeatThreshold;
    let mode = acMode || 'auto';
    let reason = '';
    if (mode === 'auto') {
      if (tempC >= cool) {
        mode = 'cool';
        reason = '气温 ≥ ' + cool + '℃，自动制冷';
      } else if (tempC <= heat) {
        mode = 'heat';
        reason = '气温 ≤ ' + heat + '℃，自动制热';
      } else {
        mode = 'off';
        reason = '气温在 ' + heat + '–' + cool + '℃ 之间，建议通风/关空调';
      }
    } else if (mode === 'off') {
      reason = '已手动关闭空调';
    } else if (mode === 'cool') {
      reason = '已手动设定制冷';
    } else {
      reason = '已手动设定制热';
    }
    const sf = hvacSizeFactor(vehicle);
    // 平均电功率（PTC 暖风 / 制冷），按温度插值，再按车型体量缩放。
    // 依据：公开冬测/热管理研究整理出的范围（见 能耗与策略资料 §3），默认取区间中值。
    const heatKw = interp(tempC, [[-30, 4.5], [-20, 4.0], [-10, 3.0], [0, 1.5], [10, 0.5], [15, 0.4]]);
    const coolKw = interp(tempC, [[20, 0], [25, 0.4], [30, 0.8], [35, 1.2], [40, 1.5], [50, 1.8]]);
    const auxKw = mode === 'cool' ? coolKw * sf : mode === 'heat' ? heatKw * sf : 0;
    const safeHours = hours > 0 ? hours : 0;
    const kwh100 = distanceKm > 0 ? (auxKw * safeHours) / distanceKm * 100 : 0;
    return {
      mode: mode,
      on: mode !== 'off',
      auto: (acMode || 'auto') === 'auto',
      auxKw: round(auxKw, 2),
      kwh100: round(kwh100, 2),
      reason: reason,
      tempC: tempC
    };
  }

  // 电池/热管理折损系数（不含座舱空调；相对 20℃ 的百公里电耗倍率）
  // 由「全车含空调的续航保持率」减去典型空调功率反推；在 45 km/h 下叠加空调后
  // 与公开冬测口径接近：-10℃≈1.7 倍、0℃≈1.33 倍、30℃≈1.09 倍。
  function batteryTempFactor(t) {
    return interp(t, [[-30, 1.70], [-20, 1.45], [-10, 1.22], [0, 1.11], [10, 1.07], [20, 1.00], [30, 1.00], [35, 1.05], [45, 1.10]]);
  }

  function fuelTempFactor(t) {
    if (t <= 20) return interp(t, [[-30, 1.18], [-20, 1.15], [-10, 1.08], [0, 1.03], [10, 1.00], [20, 1.00]]);
    if (t > 35) return 1.03 + Math.min(0.04, (t - 35) * 0.004);
    return 1.00 + Math.max(0, (t - 20) / 15) * 0.03;
  }

  // 平均速度修正：电耗取 CLTC 附近（30–45 km/h）为 1.0；油耗取 WLTC（约 45 km/h）为 1.0。
  // 120 km/h 时：纯电约 ×1.5；油耗基准 ×1.6，再按增程/插混、SUV/轿车微调。
  function evSpeedFactor(avg) {
    return interp(avg, [[20, 0.92], [30, 1.00], [45, 1.03], [60, 1.08], [90, 1.22], [120, 1.50], [140, 1.68], [160, 1.85]]);
  }

  function fuelSpeedFactor(avg, type, vehicleClass) {
    const base = interp(avg, [[30, 0.93], [45, 1.00], [60, 1.05], [90, 1.15], [110, 1.30], [120, 1.60], [140, 1.90], [160, 2.20]]);
    if (base <= 1) return base;
    const cls = vehicleClass || '';
    const large = cls.indexOf('SUV') >= 0 || cls.indexOf('MPV') >= 0 || cls.indexOf('皮卡') >= 0;
    // 仅对大 SUV 横评有实测；增程高速效率略好、轿车风阻更低，故对「超出 1 的部分」缩放。
    const k = type === 'EREV' ? 0.85 : (large ? 1.12 : 0.92);
    return 1 + (base - 1) * k;
  }

  function effectiveVehicle(vehicle, trip) {
    const evBase = Number(trip.calib && trip.calib.evRate)
      || Number(vehicle.evKwh100)
      || (vehicle.batteryKwh && vehicle.evRangeCltc ? vehicle.batteryKwh * 100 / vehicle.evRangeCltc * 1.05 : 20);
    const fuelBase = Number(trip.calib && trip.calib.fuelDepleted)
      || Number(vehicle.fuelDepleted)
      || Number(vehicle.fuelDepletedWltc)
      || 6;
    const holdBase = Number(trip.calib && trip.calib.fuelHold)
      || Number(vehicle.fuelHoldEst)
      || fuelBase * (vehicle.type === 'EREV' ? 1.1 : 1.05);
    return Object.assign({}, vehicle, {
      evKwh100Eff: evBase,
      fuelDepletedEff: fuelBase,
      fuelHoldEff: holdBase
    });
  }

  function legContexts(trip, veh, noCharging) {
    const style = STYLE[trip.driveStyle] || STYLE.normal;
    const out = [];
    for (let i = 0; i < trip.legs.length; i++) {
      const leg = trip.legs[i];
      const tempC = leg.tempC == null || leg.tempC === '' ? trip.tempC : Number(leg.tempC);
      const dist = Math.max(0.1, Number(leg.distanceKm) || 0);
      const hours = Number(leg.hours) > 0 ? Number(leg.hours) : dist / DEFAULTS.defaultSpeed;
      const avg = dist / hours;
      const climate = climateFor(tempC, leg.acMode && leg.acMode !== 'inherit' ? leg.acMode : trip.acMode,
        trip, veh, hours, dist);
      const evRate = veh.evKwh100Eff * evSpeedFactor(avg) * batteryTempFactor(tempC) * style.ev
        + climate.kwh100;
      const gammaBase = veh.evKwh100Eff / veh.fuelHoldEff;
      const fuelClimateL100 = climate.kwh100 / gammaBase * (climate.mode === 'heat' ? 0.4 : 0.85);
      const fuelHoldRate = veh.fuelHoldEff * fuelSpeedFactor(avg, veh.type, veh.class) * fuelTempFactor(tempC) * style.fuel
        + fuelClimateL100;
      const Eev = evRate * dist / 100;
      const fuelAtHold = fuelHoldRate * dist / 100;
      const gamma = Eev / Math.max(0.01, fuelAtHold);
      let charger = leg.charger;
      if (noCharging) charger = null;
      if (charger && !charger.enabled) charger = null;
      out.push({
        index: i,
        leg: leg,
        tempC: tempC,
        dist: dist,
        hours: hours,
        avgSpeed: avg,
        climate: climate,
        evRate: evRate,
        fuelHoldRate: fuelHoldRate,
        Eev: Eev,
        fuelAtHold: fuelAtHold,
        gamma: gamma,
        evSpeedFactor: evSpeedFactor(avg),
        fuelSpeedFactor: fuelSpeedFactor(avg, veh.type, veh.class),
        batteryTempFactor: batteryTempFactor(tempC),
        fuelTempFactor: fuelTempFactor(tempC),
        charger: charger ? normalizeCharger(charger, veh, trip) : null,
        fuelPrice: (leg.fuelPrice != null && leg.fuelPrice !== '' && Number(leg.fuelPrice) > 0)
          ? Number(leg.fuelPrice) : Number(trip.fuelPrice)
      });
    }
    return out;
  }

  function normalizeCharger(charger, veh, trip) {
    const kind = charger.kind || 'ac';
    const def = CHARGER_DEFAULTS[kind] || CHARGER_DEFAULTS.ac;
    let powerKw = Number(charger.powerKw) > 0 ? Number(charger.powerKw) : def.powerKw;
    if (!charger.powerKw && kind === 'dc' && veh && veh.fastChargeKw > 0) {
      powerKw = Math.min(60, veh.fastChargeKw);
    }
    return {
      kind: kind,
      label: def.label,
      price: Number(charger.price) >= 0 && charger.price !== '' && charger.price != null
        ? Number(charger.price) : def.price,
      powerKw: powerKw,
      loss: charger.loss != null && charger.loss !== '' ? Number(charger.loss) : def.loss
    };
  }

  function validTrip(trip) {
    const errs = [];
    if (!trip || !Array.isArray(trip.legs) || !trip.legs.length) errs.push('至少需要一段行程');
    if (trip && trip.legs) {
      trip.legs.forEach(function (l, i) {
        if (!(Number(l.distanceKm) > 0)) errs.push('第 ' + (i + 1) + ' 段里程必须大于 0');
        if (l.hours != null && l.hours !== '' && Number(l.hours) < 0) errs.push('第 ' + (i + 1) + ' 段时长不能为负');
        if (l.hours != null && l.hours !== '' && !isFinite(Number(l.hours))) errs.push('第 ' + (i + 1) + ' 段时长不是有效数字');
        if (l.tempC != null && l.tempC !== '' && !isFinite(Number(l.tempC))) errs.push('第 ' + (i + 1) + ' 段气温不是有效数字');
      });
    }
    if (trip) {
      if (!(Number(trip.startSoc) >= 1 && Number(trip.startSoc) <= 100)) errs.push('出发 SOC 需在 1–100%');
      if (Number(trip.socFloor) < 1 || Number(trip.socFloor) > 95) errs.push('安全 SOC 下限应在 1–95%');
      if (Number(trip.chargeCap) <= Number(trip.socFloor)) errs.push('充电上限必须高于安全 SOC 下限');
      {
        const coolT = trip.acCoolThreshold == null || trip.acCoolThreshold === '' ? 28 : Number(trip.acCoolThreshold);
        const heatT = trip.acHeatThreshold == null || trip.acHeatThreshold === '' ? 12 : Number(trip.acHeatThreshold);
        if (coolT <= heatT) errs.push('自动制冷阈值应高于自动制热阈值');
      }
      if (Number(trip.startSoc) < Number(trip.socFloor)) errs.push('出发 SOC 低于安全下限：请先充电，或把安全 SOC 下限调低');
      if (!(Number(trip.fuelPrice) > 0)) errs.push('油价必须大于 0');
      if (trip.restoreElecPrice != null && trip.restoreElecPrice !== '' &&
          (!isFinite(Number(trip.restoreElecPrice)) || Number(trip.restoreElecPrice) < 0)) errs.push('到站补电价不能为负');
      if (trip.tempC == null || trip.tempC === '' || !isFinite(Number(trip.tempC))) errs.push('请填写全程气温（用于判断空调）');
      if (trip.startFuelL != null && trip.startFuelL !== '' && Number(trip.startFuelL) < 0) errs.push('出发油量不能为负');
      if (!isFinite(Number(trip.timeValuePerHour)) || Number(trip.timeValuePerHour) < 0) errs.push('充电时间价值不能为负');
    }
    return errs;
  }

  /**
   * 动态规划：以 1% SOC 为状态，逐段决定「用多少电 / 用多少油 / 是否发动机充电」；
   * 到达有充电条件的节点后，再决定是否充电及充到多少。
   */
  function solve(trip, vehicle, options) {
    options = options || {};
    const noCharging = !!options.noCharging;
    const errors = validTrip(trip);
    if (errors.length) return { ok: false, errors: errors };
    const veh = effectiveVehicle(vehicle, trip);
    const ctxs = legContexts(trip, veh, noCharging);
    const B = Number(veh.batteryKwh);
    if (!(B > 0)) return { ok: false, errors: ['车型缺少电池容量'] };
    const n = ctxs.length;
    const floor = clamp(Math.round(Number(trip.socFloor)), SOC_MIN, 95);
    const cap = clamp(Math.round(Number(trip.chargeCap)), floor + 1, 100);
    const s0 = clamp(Math.round(Number(trip.startSoc)), 1, 100);
    const timeValue = Number(trip.timeValuePerHour) > 0 ? Number(trip.timeValuePerHour) : 0;
    const wantEndEv = !!trip.preferEndEv && !options.ignoreEndEv;
    // 「回到出发时的油量/电量」口径：到站后把电量补回出发 SOC 的估价。
    // 补电按慢充 10% 损耗计；若到站 SOC 高于出发 SOC，则按同一价格折成负费用。
    const restorePrice = (trip.restoreElecPrice == null || trip.restoreElecPrice === '' || !isFinite(Number(trip.restoreElecPrice)) || Number(trip.restoreElecPrice) < 0)
      ? DEFAULTS.restoreElecPrice : Number(trip.restoreElecPrice);
    const RESTORE_LOSS = 0.10;
    const terminalValue = function (soc) {
      const deltaKwh = (s0 - soc) / 100 * B;
      return deltaKwh / (1 - RESTORE_LOSS) * restorePrice;
    };
    const INF = Infinity;

    let layer = new Array(101).fill(INF);
    layer[s0] = 0;
    const driveParent = Array.from({ length: n }, function () { return new Array(101).fill(-1); });
    const chargeParent = Array.from({ length: n }, function () { return new Array(101).fill(-1); });
    chargeParent[0][s0] = s0;

    for (let i = 0; i < n; i++) {
      const c = ctxs[i];
      const arr = new Array(101).fill(INF);
      const arrFuel = new Array(101).fill(0);
      const arrEv = new Array(101).fill(0);
      for (let sStart = floor; sStart <= 100; sStart++) {
        const base = layer[sStart];
        if (!isFinite(base)) continue;
        for (let sEnd = floor; sEnd <= 100; sEnd++) {
          if (sEnd > sStart && !trip.allowEngineCharge) continue;
          const dBatt = (sStart - sEnd) / 100 * B; // +：电池放电
          if (dBatt > c.Eev + 1e-6) continue;      // 电量不足以纯电行驶到这里
          const avgSoc = (sStart + sEnd) / 2;
          const lowSocPenalty = 1 + Math.min(0.03, Math.max(0, 15 - avgSoc) * 0.003);
          let fuelL;
          if (dBatt >= 0) {
            fuelL = c.fuelAtHold * lowSocPenalty * (1 - dBatt / c.Eev);
          } else {
            // 发动机给电池充电：额外油量 = 充入电量 / (γ * 0.92)
            fuelL = c.fuelAtHold * lowSocPenalty + (-dBatt) / c.gamma / 0.92;
          }
          // 可选偏好：最后一段必须纯电（会放弃一部分成本最优，换静音/动力/体验）
          if (wantEndEv && i === n - 1 && fuelL >= 0.15) continue;
          const cost = base + fuelL * c.fuelPrice;
          if (cost < arr[sEnd] - 1e-9) {
            arr[sEnd] = cost;
            arrFuel[sEnd] = fuelL;
            arrEv[sEnd] = Math.max(0, Math.min(c.Eev, dBatt));
            driveParent[i][sEnd] = sStart;
          }
        }
      }
      if (i === n - 1) {
        layer = arr;
        break;
      }
      const ch = c.charger;
      if (ch) {
        const next = new Array(101).fill(INF);
        for (let sArr = floor; sArr <= 100; sArr++) {
          if (!isFinite(arr[sArr])) continue;
          for (let sTo = sArr; sTo <= cap; sTo++) {
            const addBatt = (sTo - sArr) / 100 * B;
            const grid = addBatt / (1 - ch.loss);
            const timeH = ch.powerKw > 0 ? grid / ch.powerKw : 0;
            const cost = arr[sArr] + grid * ch.price + timeH * timeValue;
            if (cost < next[sTo] - 1e-9) {
              next[sTo] = cost;
              chargeParent[i + 1][sTo] = sArr;
            }
          }
        }
        layer = next;
      } else {
        layer = arr.slice();
        for (let s = floor; s <= 100; s++) if (isFinite(arr[s])) chargeParent[i + 1][s] = s;
      }
    }

    let endSoc = -1, best = INF;
    for (let s = floor; s <= 100; s++) {
      const total = layer[s] + terminalValue(s);
      if (total < best - 1e-9 || (Math.abs(total - best) < 1e-9 && s > endSoc)) {
        best = total;
        endSoc = s;
      }
    }
    if (endSoc < 0) {
      if (wantEndEv) {
        // 末端纯电偏好不可行：退回到成本最优，并把原因告诉用户。
        const relaxed = solve(Object.assign({}, trip, { preferEndEv: false }), vehicle, options);
        if (relaxed.ok) {
          relaxed.insight = ['「最后一段纯电」在当前电量与充电条件下不可行，已按成本最优重算。提高充电上限、保留更多出发电量，或在末端前安排充电后再试。']
            .concat(relaxed.insight || []);
          return relaxed;
        }
        return relaxed;
      }
      return { ok: false, errors: ['在当前参数下没有可行方案'] };
    }

    // 反推：每段起点 SOC（充完电后）与到达 SOC
    const startAfter = new Array(n).fill(s0);
    const arrival = new Array(n).fill(0);
    arrival[n - 1] = endSoc;
    for (let i = n - 1; i >= 0; i--) {
      startAfter[i] = driveParent[i][arrival[i]];
      if (i > 0) arrival[i - 1] = chargeParent[i][startAfter[i]];
    }

    const legs = [];
    let totalFuelL = 0, totalFuelCost = 0, totalGridKwh = 0, totalBattCharged = 0,
      totalChargeCost = 0, totalTimeCost = 0, totalDist = 0, totalHours = 0;
    const chargeEvents = [];

    for (let i = 0; i < n; i++) {
      const c = ctxs[i];
      const sStart = startAfter[i];
      const sEnd = arrival[i];
      const dBatt = (sStart - sEnd) / 100 * B;
      const avgSoc = (sStart + sEnd) / 2;
      const lowSocPenalty = 1 + Math.min(0.03, Math.max(0, 15 - avgSoc) * 0.003);
      let fuelL;
      if (dBatt >= 0) fuelL = c.fuelAtHold * lowSocPenalty * (1 - dBatt / c.Eev);
      else fuelL = c.fuelAtHold * lowSocPenalty + (-dBatt) / c.gamma / 0.92;
      const fuelCost = fuelL * c.fuelPrice;

      let chargeAfter = null;
      if (i < n - 1) {
        const sNext = startAfter[i + 1];
        if (sNext > sEnd) {
          const addBatt = (sNext - sEnd) / 100 * B;
          const ch = ctxs[i].charger; // “到站可充电”属于第 i 段的终点节点
          const grid = addBatt / (1 - ch.loss);
          const timeH = ch.powerKw > 0 ? grid / ch.powerKw : 0;
          const cost = grid * ch.price;
          const tv = timeH * timeValue;
          chargeAfter = {
            fromSoc: sEnd,
            toSoc: sNext,
            addBattKwh: round(addBatt, 1),
            gridKwh: round(grid, 1),
            price: ch.price,
            powerKw: ch.powerKw,
            kind: ch.kind,
            label: ch.label,
            timeH: round(timeH, 2),
            timeMin: Math.round(timeH * 60),
            cost: round(cost, 1),
            timeCost: round(tv, 1)
          };
          totalGridKwh += grid;
          totalBattCharged += addBatt;
          totalChargeCost += cost;
          totalTimeCost += tv;
          chargeEvents.push({ afterLeg: i, name: trip.legs[i].name || ('第 ' + (i + 1) + ' 段'), charge: chargeAfter });
        }
      }

      let mode, modeLabel;
      if (fuelL < 0.15) {
        mode = 'EV'; modeLabel = '纯电';
      } else if (sEnd < sStart - 0.5) {
        mode = 'SMART'; modeLabel = '智能保电 · 电量缓降';
      } else if (sEnd > sStart + 0.5) {
        mode = 'CHARGE'; modeLabel = '强制保电 · 行车充电';
      } else {
        mode = 'HOLD'; modeLabel = '保电 · 维持电量';
      }

      totalFuelL += fuelL;
      totalFuelCost += fuelCost;
      totalDist += c.dist;
      totalHours += c.hours;

      legs.push({
        index: i,
        name: trip.legs[i].name || ('第 ' + (i + 1) + ' 段'),
        distanceKm: round(c.dist, 1),
        hours: round(c.hours, 2),
        avgSpeed: round(c.avgSpeed, 0),
        tempC: c.tempC,
        climate: c.climate,
        startSoc: sStart,
        endSoc: sEnd,
        mode: mode,
        modeLabel: modeLabel,
        targetSoc: sEnd,
        fuelL: round(fuelL, 2),
        fuelCost: round(fuelCost, 1),
        batteryUsedKwh: round(Math.max(0, dBatt), 1),
        evKwhPer100: round(c.evRate, 1),
        fuelHoldPer100: round(c.fuelHoldRate, 1),
        fuelPer100: round(fuelL / c.dist * 100, 2),
        avgSoc: round(avgSoc, 0),
        chargeAfter: chargeAfter,
        evSpeedFactor: round(c.evSpeedFactor, 2),
        fuelSpeedFactor: round(c.fuelSpeedFactor, 2),
        batteryTempFactor: round(c.batteryTempFactor, 2)
      });
    }

    const restoreKwh = (s0 - endSoc) / 100 * B;
    const restoreGridKwh = restoreKwh / (1 - RESTORE_LOSS);
    const restoreCost = restoreGridKwh * restorePrice;
    const totalCost = totalFuelCost + totalChargeCost + totalTimeCost + restoreCost;
    const totalElecUse = legs.reduce(function (a, l) { return a + l.batteryUsedKwh; }, 0);

    // 基线：不做任何充电、只分配初始电量与燃油时的最低成本
    let baseline = null;
    if (!noCharging) {
      const b = solve(trip, vehicle, { noCharging: true, _skipBaseline: true });
      if (b.ok) baseline = {
        cost: b.totals.cost,
        fuelL: b.totals.fuelL,
        chargeCost: 0,
        savings: round(b.totals.cost - totalCost, 1),
        legs: b.legs.map(function (l) { return { mode: l.mode, startSoc: l.startSoc, endSoc: l.endSoc }; })
      };
    }

    // 加油建议（按油箱 15% 作为余量）
    const fuelPlan = buildFuelPlan(trip, veh, legs);

    const climateCounts = { cool: 0, heat: 0, off: 0 };
    legs.forEach(function (l) { climateCounts[l.climate.mode] = (climateCounts[l.climate.mode] || 0) + 1; });

    const insight = buildInsight(legs, baseline, chargeEvents);
    if (restoreCost > 0.5) {
      insight.push('已按「回到出发时的油量/电量」计费：到站后把电量从 ' + endSoc + '% 补回出发的 ' + s0 + '% 需要 ' +
        round(restoreKwh, 1) + ' kWh（约 ¥' + Math.round(restoreCost) + '，按 ¥' + restorePrice + '/kWh、慢充 10% 损耗）；油费按全程耗油量补回。');
    } else if (restoreCost < -0.5) {
      insight.push('到站电量 ' + endSoc + '% 高于出发的 ' + s0 + '%，多出的 ' + round(-restoreKwh, 1) + ' kWh 按 ¥' + restorePrice + '/kWh 折价 ¥' +
        Math.round(-restoreCost) + '，已从总费用中扣除。');
    }

    return {
      ok: true,
      vehicle: veh,
      context: ctxs,
      legs: legs,
      charges: chargeEvents,
      fuelPlan: fuelPlan,
      climateCounts: climateCounts,
      totals: {
        distanceKm: round(totalDist, 1),
        hours: round(totalHours, 2),
        fuelL: round(totalFuelL, 1),
        fuelCost: round(totalFuelCost, 0),
        gridKwh: round(totalGridKwh, 1),
        batteryChargedKwh: round(totalBattCharged, 1),
        chargeCost: round(totalChargeCost, 0),
        timeCost: round(totalTimeCost, 0),
        restoreKwh: round(restoreKwh, 1),
        restoreGridKwh: round(restoreGridKwh, 1),
        restorePrice: restorePrice,
        restoreLoss: RESTORE_LOSS,
        restoreCost: round(restoreCost, 1),
        cost: round(totalCost, 0),
        electricityUsedKwh: round(totalElecUse, 1),
        finalSoc: arrival[n - 1],
        startSoc: s0,
        startFuelL: Number(trip.startFuelL) || 0,
        fuelEndL: round((Number(trip.startFuelL) || 0) - totalFuelL, 1),
        chargeStops: chargeEvents.length,
        evShare: totalDist > 0 ? round(legs.reduce(function (a, l) { return a + (l.mode === 'EV' ? l.distanceKm : 0); }, 0) / totalDist * 100, 0) : 0
      },
      baseline: baseline,
      insight: insight,
      errors: []
    };
  }

  function buildFuelPlan(trip, veh, legs) {
    const start = Number(trip.startFuelL) || 0;
    const tank = Number(veh.tankL) > 0 ? Number(veh.tankL) : 60;
    const reserve = Math.min(8, Math.max(3, tank * 0.15));
    const target = Math.min(tank, Math.round(tank * 0.8));
    const events = [];
    let fuel = start;
    if (fuel < legs[0].fuelL + reserve) {
      const add = Math.max(0, Math.min(target - fuel, legs[0].fuelL + reserve - fuel));
      if (add > 0.5) {
        events.push({
          node: 0,
          label: '出发前',
          liters: round(add, 0),
          note: '出发前建议加油约 ' + Math.round(add) + ' L，到 ' + Math.round(Math.min(tank, fuel + add)) + ' L'
        });
        fuel += add;
      }
    }
    for (let i = 0; i < legs.length; i++) {
      fuel -= legs[i].fuelL;
      if (i === legs.length - 1) break;
      const nextNeed = legs[i + 1].fuelL + reserve;
      if (fuel < nextNeed) {
        const add = Math.min(target - fuel, Math.max(nextNeed - fuel, target * 0.5));
        if (add > 0.5) {
          events.push({
            node: i + 1,
            label: (legs[i].name || ('第 ' + (i + 1) + ' 段')) + ' 到达后',
            liters: round(add, 0),
            note: '加约 ' + Math.round(add) + ' L（至约 ' + Math.min(tank, Math.round(fuel + add)) + ' L），避免下一段低油量'
          });
          fuel += add;
        }
      }
    }
    return {
      tankL: tank,
      startFuelL: round(start, 1),
      endFuelL: round(fuel, 1),
      reserveL: round(reserve, 1),
      events: events,
      needRefuel: events.length > 0 || fuel < reserve
    };
  }

  function buildInsight(legs, baseline, charges) {
    const out = [];
    if (legs.length === 0) return out;
    // 末端纯电
    const last = legs[legs.length - 1];
    if (last.mode === 'EV') {
      out.push('最后一段（' + last.name + '，' + last.distanceKm + ' km）安排纯电，到站剩余 SOC ' + last.endSoc + '%。');
    }
    // 先保电后用电的段
    const holdIdx = legs.findIndex(function (l) { return l.mode === 'HOLD' || l.mode === 'CHARGE'; });
    const evIdx = legs.findIndex(function (l) { return l.mode === 'EV'; });
    if (holdIdx >= 0 && evIdx > holdIdx) {
      out.push('已把电量留给后半程：前面用油保电/行车充电，后面纯电或降 SOC 使用；具体见逐段建议。');
    }
    if (charges.length) {
      out.push('全程安排 ' + charges.length + ' 次途中充电，共充入电池约 ' +
        charges.reduce(function (a, c) { return a + c.charge.addBattKwh; }, 0).toFixed(1) + ' kWh。');
    } else {
      out.push('本行程没有安排途中充电：初始电量按“每公里省油最多”的方式分配。若有便宜充电点，可在行程里把“到站可充电”勾上再算。');
    }
    if (baseline && baseline.savings > 0) {
      out.push('与全程不充电的最优方案相比，预计少花 ¥' + Math.round(baseline.savings) + '（已按你填的充电时间价值计入）。');
    } else if (baseline && baseline.savings <= 0) {
      out.push('按当前电价/时间成本，途中充电相对“不充电”没有明显省钱；可调高时间价值或取消部分充电。');
    }
    if (legs.some(function (l) { return l.climate.auto && l.climate.on; })) {
      const names = [];
      legs.forEach(function (l) { if (l.climate.auto && l.climate.on) names.push(l.name); });
      out.push('按气温自动判断：' + names.length + ' 段需要开空调（' + names.slice(0, 3).join('、') + (names.length > 3 ? ' 等' : '') + '）。');
    }
    return out;
  }

  function makeDefaultTrip(vehicle) {
    return {
      vehicleId: vehicle ? vehicle.id : null,
      startSoc: DEFAULTS.startSoc,
      startFuelL: DEFAULTS.startFuelL,
      tempC: DEFAULTS.tempC,
      acMode: DEFAULTS.acMode,
      acCoolThreshold: DEFAULTS.acCoolThreshold,
      acHeatThreshold: DEFAULTS.acHeatThreshold,
      socFloor: DEFAULTS.socFloor,
      chargeCap: DEFAULTS.chargeCap,
      fuelPrice: DEFAULTS.fuelPrice,
      restoreElecPrice: DEFAULTS.restoreElecPrice,
      timeValuePerHour: DEFAULTS.timeValuePerHour,
      driveStyle: DEFAULTS.driveStyle,
      calib: { evRate: null, fuelDepleted: null, fuelHold: null },
      legs: [
        { name: 'D1 出发段', distanceKm: 320, hours: 3.5, tempC: null, acMode: 'inherit', charger: { enabled: true, kind: 'ac', price: 0.8, powerKw: 7 } },
        { name: 'D2 中途段', distanceKm: 260, hours: 3.0, tempC: null, acMode: 'inherit', charger: null },
        { name: 'D3 终点段', distanceKm: 120, hours: 2.0, tempC: null, acMode: 'inherit', charger: null }
      ]
    };
  }

  const api = {
    DEFAULTS: DEFAULTS,
    STYLE: STYLE,
    CHARGER_DEFAULTS: CHARGER_DEFAULTS,
    climateFor: climateFor,
    batteryTempFactor: batteryTempFactor,
    fuelTempFactor: fuelTempFactor,
    evSpeedFactor: evSpeedFactor,
    fuelSpeedFactor: fuelSpeedFactor,
    effectiveVehicle: effectiveVehicle,
    normalizeCharger: normalizeCharger,
    validTrip: validTrip,
    solve: solve,
    makeDefaultTrip: makeDefaultTrip,
    round: round,
    hvacSizeFactor: hvacSizeFactor
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.RoadbookEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
