(async () => {
  const CONFIG = {
    from: '2026-07-01',                          // inclusive
    to: new Date().toISOString().slice(0, 10),   // today (last day may be partial)
    eic: null,                     // OM pre dodávku (EIC); null = automaticky
    importEic: null,               // OM pre odber (EIC); null = automaticky (iné OM ako dodávka má prednosť)
    exportRole: 'PS_MINUS',                      // Činná dodávka (export to grid) -> kredit
    importRole: 'PS_PLUS',                       // Činná odber (import from grid) -> čerpanie
    useRegisters: true,            // odber za celé mesiace z odpočtov elektromera; false = len 15-min dáta
    prices: { P1: 0.08211, P2: 0.04760, P3: 0.08092, P4: 0.04879 },  // €/kWh za dodávku podľa pásma
    buyPrice: 0.1467,              // €/kWh odberu: DD2 silová elektrina s DPH (0.1233 bez DPH), cenník ZSE od 1.1.2026

    // Poplatky, ktoré sa z virtuálnej batérie NEodrátavajú — platia sa vždy. Ceny bez DPH.
    vat: 0.19,
    breakerA: 25,                  // hlavný istič (A)
    phases: 3,                     // 3-fázový istič: €/A × 3 × A
    fees: {
      perAMonth: 0.1254,           // D3 Aktiv, pevná zložka €/A/mes. (OM s výrobou má D3 Aktiv), cenník ZSD od 1.7.2026
      perOMMonth: 1.50,            // mesačná platba za dodávku DD2 (ZSE)
      vbMonth: 3 / 1.19,           // mesačný poplatok za Virtuálnu batériu Flexi: 3 € s DPH
      distKwh: 0.003962,           // D3 Aktiv, variabilná zložka za distribúciu
      lossKwh: 0.007468,           // straty pri distribúcii (domácnosti)
      tpsKwh: 0.0141,              // tarifa za prevádzkovanie systému (OKTE) 2026
      tssKwh: 0.0110,              // tarifa za systémové služby (SEPS) 2026
      njfKwh: 0.0033,              // odvod do Národného jadrového fondu
    },
  };
  const easter = (y) => {
    const a=y%19,b=(y/100)|0,c=y%100,d=(b/4)|0,e=b%4,f=((b+8)/25)|0,g=((b-f+1)/3)|0,
      h=(19*a+b-d-g+15)%30,i=(c/4)|0,k=c%4,l=(32+2*e+2*i-h-k)%7,m=((a+11*h+22*l)/451)|0;
    return new Date(y,(((h+l-7*m+114)/31)|0)-1,((h+l-7*m+114)%31)+1);
  };
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
  const holidayCache = {};
  const isHoliday = (dateStr) => {
    const y = +dateStr.slice(0, 4);
    if (!holidayCache[y]) {
      const s = new Set([`${y}-01-01`,`${y}-01-06`,`${y}-05-01`,`${y}-05-08`,`${y}-07-05`,
        `${y}-08-29`,`${y}-09-15`,`${y}-11-01`,`${y}-11-17`,`${y}-12-24`,`${y}-12-25`,`${y}-12-26`]);
      const es = easter(y);
      const gf = new Date(es); gf.setDate(es.getDate() - 2); s.add(iso(gf));
      const em = new Date(es); em.setDate(es.getDate() + 1); s.add(iso(em));
      holidayCache[y] = s;
    }
    return holidayCache[y].has(dateStr);
  };
  const bandOf = (dateStr, hour) => {
    const dow = new Date(dateStr + 'T12:00:00').getDay();
    if (dow === 0 || dow === 6 || isHoliday(dateStr)) return 'P4';
    if (hour <= 9) return 'P1';
    if (hour <= 17) return 'P2';
    return 'P3';
  };

  const csrfResp = await fetch('/portal/api/security/checkUser', { headers: { accept: 'application/json' } });
  const csrf = csrfResp.headers.get('X-CSRF');
  const who = await csrfResp.json().catch(() => null);
  if (who?.data?.checkResult === 'NOT_AUTHENTICATED') { console.error('Nie ste prihlásený.'); return; }
  const hdrs = { 'content-type': 'application/json', accept: 'application/json', ...(csrf ? { 'x-csrf': csrf } : {}) };

  const user = (await (await fetch('/portal/api/commons/getUser', { headers: hdrs })).json())?.data;
  const bpa = user?.businessPartnerAssignments?.[0];
  if (!bpa) { console.error('Účet nemá priradeného obchodného partnera.'); return; }
  const businessPartnerId = bpa.businessPartnerId;
  const businessRoleId = (bpa.businessRoleIds || [])[0] || 'KZ';
  const source = user?.customizationParameters?.find(p => p.key === 'intervalData.defaultSource')?.value || 'KOC';
  console.log(`Partner: ${bpa.businessPartnerName} (${businessPartnerId}), rola ${businessRoleId}, zdroj ${source}`);

  let dps = null;
  try {
    const r = await fetch('/portal/api/delivery-points-list/loadDeliveryPoints', {
      method: 'POST', headers: hdrs,
      body: JSON.stringify({ filter: { onlyActive: true, smartMeterEnabled: null, dateFrom: '', dateTo: '' }, businessPartnerId, businessRoleId }),
    });
    if (r.status === 200) { const j = await r.json(); if (Array.isArray(j?.data)) dps = j.data; }
    else console.error('loadDeliveryPoints HTTP', r.status);
  } catch (e) { console.error('loadDeliveryPoints', e.message); }
  if (!dps?.length) { console.error('Nepodarilo sa načítať odberné miesta.'); return; }
  console.table(dps.map(d => ({ deliveryPointId: d.deliveryPointId, eic: d.eic, type: d.type, tarif: d.tarifType, interval: d.showIntervalData })));

  const cands = dps.filter(d => d.showIntervalData !== false);
  if (!cands.length) { console.error('Žiadne OM nemá intervalové dáta.'); return; }

  const call = async (dpId, profileRole, from, to) => {
    const r = await fetch('/portal/api/interval-data/getProfileData', {
      method: 'POST', headers: hdrs,
      body: JSON.stringify({ filter: { deliveryPointId: dpId, from, to, profileRole, loadProfileRoles: true }, businessPartnerId, businessRoleId, source }),
    });
    if (r.status !== 200) throw new Error('HTTP ' + r.status);
    return r.json();
  };

  // 7-day request blocks covering from..to (the portal serves interval data a week at a time).
  const weeks = (from, to) => {
    const out = [];
    let cur = new Date(from + 'T00:00:00');
    const end = new Date(to + 'T00:00:00');
    while (cur <= end) {
      const ce = new Date(cur); ce.setDate(ce.getDate() + 6);
      out.push([iso(cur), iso(ce > end ? end : ce)]);
      cur = new Date(ce); cur.setDate(cur.getDate() + 1);
    }
    return out;
  };
  const chunks = weeks(CONFIG.from, CONFIG.to);

  // Export and import can sit on different OMs (e.g. OMV = výroba, OMS = spotreba), so each role
  // is looked up on its own: the pinned EIC if set, otherwise the first OM whose first week has values.
  const hasValues = (data) => (data?.profileData?.dailyIntervalData || [])
    .some((d) => (d.values || []).some((v) => typeof v.measuredValue === 'number'));
  const pickDp = async (role, pinEic, prefer) => {
    const list = pinEic ? cands.filter(d => d.eic === pinEic) : [...cands];
    list.sort((a, b) => prefer(b) - prefer(a));
    for (const cand of list) {
      try {
        const probe = await call(cand.deliveryPointId, role, chunks[0][0], chunks[0][1]);
        if (probe?.data?.intervalDataProvided && hasValues(probe.data)) {
          console.log(`✔ ${role}: OM ${cand.eic} (DP ${cand.deliveryPointId}, ${cand.type}), jednotka ${probe.data.profileData.measuredValueUnit}`);
          return cand;
        }
        // The portal returns the roles this OM offers (loadProfileRoles) — show them so a wrong name is easy to fix.
        const roles = Object.entries(probe?.data || {}).filter(([k]) => /role/i.test(k) && k !== 'profileData');
        console.log(`– ${role}: OM ${cand.eic} (DP ${cand.deliveryPointId}) bez dát. Roly OM:`, roles.length ? Object.fromEntries(roles) : '?');
      } catch (e) { console.warn(`${role}: DP ${cand.deliveryPointId}:`, e.message); }
    }
    return null;
  };
  const expDp = await pickDp(CONFIG.exportRole, CONFIG.eic, (d) => d.type === 'SUPPLY');
  if (!expDp) { console.error(`Žiadne OM nevrátilo ${CONFIG.exportRole} dáta.`); return; }
  // Import: a CONSUMPTION OM (OMS) first, then any OM other than the export one.
  const impDp = await pickDp(CONFIG.importRole, CONFIG.importEic, (d) => 2 * (d.type === 'CONSUMPTION') + (d !== expDp));
  if (!impDp) console.warn(`Žiadne OM nevrátilo ${CONFIG.importRole} dáta — odber sa ráta ako 0. Nastav CONFIG.importRole/importEic.`);

  // Import comes from the register readings (odpočty) of the import OM: cumulative kWh read at
  // every month end, already summed per month, so whole months need no interval data at all. The
  // export credit depends on the hour (bands P1–P4), which a single register cannot tell, so the
  // export always uses interval data. Matching both sources showed they agree to rounding.
  const dayMs = 864e5, at = (d) => new Date(d + 'T12:00:00');
  const regMonths = {};   // month -> kWh, whole months inside from..to only
  if (impDp && CONFIG.useRegisters) {
    const dayBeforeFrom = iso(new Date(at(CONFIG.from) - dayMs));
    const regFrom = at(CONFIG.from); regFrom.setMonth(regFrom.getMonth() - 2);
    // getData needs the meter's serial and equipment number, so list the meters first and read
    // each one that was installed during the period (a meter swap leaves two).
    const regPost = async (path, filter) => {
      const r = await fetch('/portal/api/register-data/' + path, {
        method: 'POST', headers: hdrs, body: JSON.stringify({ filter, businessPartnerId, businessRoleId }),
      });
      if (r.status !== 200) throw new Error(`${path} HTTP ${r.status}`);
      return (await r.json())?.data;
    };
    let rows = null;
    try {
      const range = { deliveryPointId: impDp.deliveryPointId, dateFrom: iso(regFrom), dateTo: CONFIG.to };
      const devices = (await regPost('getDevicesForDeliveryPoint', range) || [])
        .filter((d) => d.dateFrom <= range.dateTo && d.dateTo >= range.dateFrom);
      rows = [];
      for (const d of devices) {
        rows.push(...(await regPost('getData', { ...range, deviceSerialNumber: d.serialNumber, deviceEquipmentNumber: d.equipmentNumber }) || []));
      }
    } catch (e) { console.warn('Odpočty:', e.message); }
    if (!Array.isArray(rows) || !rows.length) {
      console.warn('Odpočty sa nepodarilo načítať — odber sa berie z 15-min dát za celé obdobie.');
    } else {
      // device -> date -> { t1, vt, nt }; a meter swap starts a new device with its own counters.
      const devs = new Map();
      for (const x of rows) {
        const k = /ODBER_1T$/.test(x.counterId) ? 't1' : /ODBER_VT$/.test(x.counterId) ? 'vt' : /ODBER_NT$/.test(x.counterId) ? 'nt' : null;
        if (!k || typeof x.settlementState !== 'number') continue;
        const dev = devs.get(x.deviceSerialNumber) ?? devs.set(x.deviceSerialNumber, new Map()).get(x.deviceSerialNumber);
        (dev.get(x.settlementDate) ?? dev.set(x.settlementDate, {}).get(x.settlementDate))[k] = x.settlementState;
      }
      const acc = {};   // month -> { kWh, days covered }
      for (const dev of devs.values()) {
        const pts = [...dev.entries()].map(([d, s]) => [d, s.t1 ?? (s.vt ?? 0) + (s.nt ?? 0)]).sort((a, b) => a[0].localeCompare(b[0]));
        for (let i = 1; i < pts.length; i++) {
          const [d0, v0] = pts[i - 1], [d1, v1] = pts[i];
          const mk = d1.slice(0, 7);
          // Only readings inside from..to, and only intervals that stay within one month.
          if (d0 < dayBeforeFrom || d1 > CONFIG.to || iso(new Date(at(d0).getTime() + dayMs)).slice(0, 7) !== mk) continue;
          const g = (acc[mk] ??= { kWh: 0, days: 0 });
          g.kWh += v1 - v0; g.days += Math.round((at(d1) - at(d0)) / dayMs);
        }
      }
      for (const [mk, g] of Object.entries(acc)) {
        const [y, m] = mk.split('-').map(Number);
        if (g.days === new Date(y, m, 0).getDate()) regMonths[mk] = g.kWh;   // partial month: interval data
      }
      console.log(`✔ odber z odpočtov: ${Object.keys(regMonths).sort().join(', ') || '—'}`);
    }
  }
  // Interval import only for the days no whole-month reading covers (typically the current month).
  const impChunks = [];
  for (let d = at(CONFIG.from), run = null; ; d = new Date(d.getTime() + dayMs)) {
    const ds = iso(d), done = ds > CONFIG.to, covered = !done && ds.slice(0, 7) in regMonths;
    if (!done && !covered) { run ??= ds; continue; }
    if (run) { impChunks.push(...weeks(run, iso(new Date(d.getTime() - dayMs)))); run = null; }
    if (done) break;
  }

  // Downloads one profile role over the given blocks: Map date -> dailyIntervalData entry.
  const fetchRole = async (dp, role, blocks) => {
    const days = new Map();
    if (!dp) return days;
    for (const [f, t] of blocks) {
      const j = await call(dp.deliveryPointId, role, f, t);
      for (const d of (j?.data?.profileData?.dailyIntervalData || [])) days.set(d.date, d);
    }
    return days;
  };
  const expDays = await fetchRole(expDp, CONFIG.exportRole, chunks);
  const impDays = await fetchRole(impDp, CONFIG.importRole, impChunks);

  const agg = { P1:{kwh:0,eur:0}, P2:{kwh:0,eur:0}, P3:{kwh:0,eur:0}, P4:{kwh:0,eur:0} };
  const perDay = new Map(), perMonth = {};
  const row = (date) => perDay.get(date) ?? perDay.set(date, { date, exp_kWh: 0, kredit_EUR: 0, imp_kWh: 0, odber_EUR: 0, portal_exp_kWh: null, portal_imp_kWh: null }).get(date);
  const mon = (date) => (perMonth[date.slice(0, 7)] ??= { exp_kWh: 0, kredit_EUR: 0, imp_kWh: 0, odber_EUR: 0 });
  let missing = 0;
  for (const [date, day] of expDays) {
    const r = row(date), m = mon(date);
    for (const v of (day.values || [])) {
      if (typeof v.measuredValue !== 'number') { missing++; continue; }
      const kwh = v.measuredValue / 4;
      const band = bandOf(v.dateMeasuredAt || date, +String(v.measuredAt).slice(0, 2));
      const eur = kwh * CONFIG.prices[band];
      agg[band].kwh += kwh; agg[band].eur += eur;
      r.exp_kWh += kwh; r.kredit_EUR += eur; m.exp_kWh += kwh; m.kredit_EUR += eur;
    }
    r.portal_exp_kWh = day.consumption ?? null;
  }
  for (const [date, day] of impDays) {
    if (date.slice(0, 7) in regMonths) continue;   // a block may reach into a register month
    const r = row(date), m = mon(date);
    for (const v of (day.values || [])) {
      if (typeof v.measuredValue !== 'number') { missing++; continue; }
      const kwh = v.measuredValue / 4;   // DD2 is single-rate: one price for every slot
      r.imp_kWh += kwh; r.odber_EUR += kwh * CONFIG.buyPrice;
      m.imp_kWh += kwh; m.odber_EUR += kwh * CONFIG.buyPrice;
    }
    r.portal_imp_kWh = day.consumption ?? null;
  }
  for (const [mk, kwh] of Object.entries(regMonths)) {
    const m = mon(mk + '-01');
    m.imp_kWh = kwh; m.odber_EUR = kwh * CONFIG.buyPrice; m.zdroj = 'odpočet';
  }

  const f2 = (x) => +x.toFixed(2);

  const names = { P1:'Pásmo 1 (00–10 prac.deň)', P2:'Pásmo 2 (10–18 prac.deň)', P3:'Pásmo 3 (18–24 prac.deň)', P4:'Pásmo 4 (víkend/sviatok)' };
  const sum = (o, k) => Object.values(o).reduce((s, a) => s + a[k], 0);
  const expKwh = sum(agg, 'kwh'), credit = sum(agg, 'eur');
  const impKwh = sum(perMonth, 'imp_kWh'), cost = sum(perMonth, 'odber_EUR');

  // Fees on top of the energy price. Monthly ones are prorated by the days of the month
  // that fall inside from..to, so a partial first/last month is not charged in full.
  const F = CONFIG.fees, vatK = 1 + CONFIG.vat;
  const fixedPerMonth = (F.perAMonth * CONFIG.breakerA * (CONFIG.phases === 3 ? 3 : 1) + F.perOMMonth + F.vbMonth) * vatK;
  const gridPerKwh = (F.distKwh + F.lossKwh + F.tpsKwh + F.tssKwh + F.njfKwh) * vatK;
  const monthShare = (mk) => {
    const [y, m] = mk.split('-').map(Number), dim = new Date(y, m, 0).getDate();
    const a = CONFIG.from.slice(0, 7) === mk ? +CONFIG.from.slice(8) : 1;
    const b = CONFIG.to.slice(0, 7) === mk ? +CONFIG.to.slice(8) : dim;
    return (b - a + 1) / dim;
  };
  for (const [mk, v] of Object.entries(perMonth)) {
    v.fix_EUR = fixedPerMonth * monthShare(mk);
    v.siet_EUR = v.imp_kWh * gridPerKwh;
  }
  const fixed = sum(perMonth, 'fix_EUR'), grid = sum(perMonth, 'siet_EUR');

  console.log(`\n%c=== DODÁVKA (kredit) ${CONFIG.from} → ${CONFIG.to}  (OM ${expDp.eic}) ===`, 'font-weight:bold');
  console.table(Object.fromEntries(Object.entries(agg).map(([b, a]) => [names[b], { kWh: f2(a.kwh), 'EUR/kWh': CONFIG.prices[b], EUR: f2(a.eur) }])));

  // Flexi is a buy-back: whatever credit is left after the annual settlement is paid out, so the
  // amount to pay is the same whether ZSE nets the credit against the energy alone or against the
  // whole bill. The two only differ in when the credit runs out, so both months are shown.
  console.log(`\n%c=== PO MESIACOCH (odber oceňovaný ${CONFIG.buyPrice} €/kWh) ===`, 'font-weight:bold');
  let run = 0, runE = 0, emptyIn = null, emptyInE = null;
  console.table(Object.fromEntries(Object.keys(perMonth).sort().map((k) => {
    const v = perMonth[k];
    run += v.kredit_EUR - v.odber_EUR - v.fix_EUR - v.siet_EUR;
    runE += v.kredit_EUR - v.odber_EUR;
    emptyIn = run < 0 ? emptyIn ?? k : null;
    emptyInE = runE < 0 ? emptyInE ?? k : null;
    return [k, { 'dodávka kWh': f2(v.exp_kWh), 'kredit €': f2(v.kredit_EUR), 'odber kWh': f2(v.imp_kWh), 'zdroj odberu': v.zdroj ?? 'interval', 'odber €': f2(v.odber_EUR),
      'mesačné platby €': f2(v.fix_EUR), 'sieťové za kWh €': f2(v.siet_EUR), 'zostatok kreditu €': f2(run) }];
  })));
  console.table([...perDay.values()].sort((a, b) => a.date.localeCompare(b.date)).map((r) => ({
    ...r, exp_kWh: f2(r.exp_kWh), kredit_EUR: +r.kredit_EUR.toFixed(3), imp_kWh: f2(r.imp_kWh), odber_EUR: +r.odber_EUR.toFixed(3),
  })));
  if (missing) console.warn(`${missing} 15-min slotov nemalo hodnotu — posledný deň býva neúplný.`);

  const costs = cost + fixed + grid, net = costs - credit, spent = Math.min(credit, costs);
  console.log(`%cKREDIT (dodávka):  ${f2(expKwh)} kWh  =>  ${f2(credit)} €`, 'font-size:14px;font-weight:bold;color:#0a0');
  console.log(`\n%c=== NÁKLADY (s DPH ${CONFIG.vat * 100} %) ===`, 'font-weight:bold');
  console.table({
    [`Silová elektrina (${f2(impKwh)} kWh × ${CONFIG.buyPrice} €/kWh)`]: { '€': f2(cost) },
    [`Mesačné platby (istič ${CONFIG.phases}×${CONFIG.breakerA} A, dodávka, VB)`]: { '€': f2(fixed) },
    [`Sieťové poplatky za odber (${gridPerKwh.toFixed(5)} €/kWh × ${f2(impKwh)} kWh)`]: { '€': f2(grid) },
    'SPOLU NÁKLADY': { '€': f2(costs) },
    'Kredit z VB': { '€': f2(-credit) },
  });
  console.log(`%cMINUTÉ Z BATÉRIE:  ${f2(spent)} €`, 'font-size:16px;font-weight:bold');
  if (emptyIn || emptyInE) console.log(`%cKredit sa minul — ak sa strháva celá faktúra: ${emptyIn ?? 'nie'}; ak len silová elektrina: ${emptyInE ?? 'nie'}.`, 'font-size:14px;color:#a60');
  if (net > 0) console.log(`%cSPOLU ZAPLATIŤ: ${f2(net)} €`, 'font-size:16px;font-weight:bold;color:#c00');
  else console.log(`%cPREPLATOK (ZSE vyplatí): ${f2(-net)} €`, 'font-size:16px;font-weight:bold;color:#0a0');
  if (!F.vbMonth) console.warn('Mesačný poplatok za Virtuálnu batériu (CONFIG.fees.vbMonth) je 0 — doplň ho z faktúry.');
  return {
    om: expDp.eic, importOm: impDp?.eic ?? null, exportKwh: f2(expKwh), creditEur: f2(credit), importKwh: f2(impKwh), importEur: f2(cost),
    fixedEur: f2(fixed), gridFeesEur: f2(grid), costsEur: f2(costs), spentEur: f2(spent), creditEmptyIn: emptyIn, creditEmptyInEnergyOnly: emptyInE,
    billEur: f2(Math.max(0, net)), refundEur: f2(Math.max(0, -net)),
    perMonth, bands: agg,
  };
})();
