import {
  buildStaticFallback,
  decodeEntities,
  fetchText,
  normName,
  parseNumOrZero,
  stripTags,
  type Difficulty,
  type LiveResortCond,
  type ParsedLift,
  type ParsedTrail,
} from './feedUtils.ts';

/**
 * Shared Alterra mtnpowder JSON feed parser (Blue Mountain resortId=3, Mont-Tremblant resortId=4)
 */
export async function fetchMtnPowderLive(
  mtnPowderId: number,
  catalogKey: string,
  defaultZone: string,
  defaults: {
    runsTotal: number;
    liftsTotal: number;
    weatherSummary: string;
    closedNote: string;
  }
): Promise<LiveResortCond> {
  const fallback = buildStaticFallback(catalogKey, defaultZone);
  const data: LiveResortCond = {
    overnightCm: 0,
    snow24hCm: 0,
    snow48hCm: 0,
    snow7dCm: 0,
    baseCm: 0,
    upperBaseCm: 0,
    seasonCm: 0,
    runsOpen: 0,
    runsTotal: defaults.runsTotal,
    groomedCount: 0,
    liftsOpen: 0,
    liftsTotal: defaults.liftsTotal,
    tempCurrentC: null,
    tempHighC: null,
    weatherSummary: defaults.weatherSummary,
    notes: '',
    lastUpdated: new Date().toISOString(),
    dailyRunReportPdf: null,
    dailyGroomingPdf: null,
    lifts: fallback.lifts,
    trails: fallback.trails,
  };

  try {
    const raw = await fetchText(`https://mtnpowder.com/feed?resortId=${mtnPowderId}`, 8000);
    const feed = JSON.parse(raw);
    const sr = feed?.SnowReport || {};
    const baseArea = sr.BaseArea || {};
    const summitArea = sr.SummitArea || baseArea;

    if (feed?.LastUpdate) {
      data.lastUpdated = String(feed.LastUpdate).replace(/T/, ' ').slice(0, 16) + ' ET';
    }

    data.overnightCm = Math.max(
      parseNumOrZero(summitArea.SinceLiftsClosedCm),
      parseNumOrZero(baseArea.SinceLiftsClosedCm)
    );
    data.snow24hCm = Math.max(
      parseNumOrZero(summitArea.Last24HoursCm),
      parseNumOrZero(baseArea.Last24HoursCm)
    );
    data.snow48hCm = Math.max(
      parseNumOrZero(summitArea.Last48HoursCm),
      parseNumOrZero(baseArea.Last48HoursCm)
    );
    data.snow7dCm = Math.max(
      parseNumOrZero(summitArea.Last7DaysCm),
      parseNumOrZero(baseArea.Last7DaysCm)
    );
    data.baseCm = parseNumOrZero(baseArea.BaseCm ?? sr.SnowBaseRangeCM);
    data.upperBaseCm = Math.max(data.baseCm, parseNumOrZero(summitArea.BaseCm));
    data.seasonCm = parseNumOrZero(sr.SeasonTotalCm);

    if (typeof sr.TotalOpenTrails === 'number') data.runsOpen = sr.TotalOpenTrails;
    if (typeof sr.TotalTrails === 'number' && sr.TotalTrails > 0) data.runsTotal = sr.TotalTrails;
    if (typeof sr.GroomedTrails === 'number') data.groomedCount = sr.GroomedTrails;
    if (typeof sr.TotalOpenLifts === 'number') data.liftsOpen = sr.TotalOpenLifts;
    if (typeof sr.TotalLifts === 'number' && sr.TotalLifts > 0) data.liftsTotal = sr.TotalLifts;

    const ccBase = feed?.CurrentConditions?.Base || {};
    const ccSummit = feed?.CurrentConditions?.Summit || {};
    const tStr = ccSummit.TemperatureC !== '--' ? ccSummit.TemperatureC : ccBase.TemperatureC;
    if (tStr && tStr !== '--' && !Number.isNaN(parseFloat(tStr))) {
      data.tempCurrentC = parseFloat(tStr);
    }
    const thStr = ccBase.TemperatureHighC;
    if (thStr && thStr !== '--' && !Number.isNaN(parseFloat(thStr))) {
      data.tempHighC = parseFloat(thStr);
    }
    if (ccBase.Skies && ccBase.Skies !== '--') {
      data.weatherSummary = String(ccBase.Skies);
    }

    const reportTxt = [sr.Alert, sr.Report, sr.News]
      .filter((s) => typeof s === 'string' && s.trim() && s.trim() !== '--')
      .map((s) => stripTags(s))
      .join(' ');
    if (reportTxt) {
      data.notes = reportTxt.slice(0, 280);
    } else if (data.runsOpen === 0) {
      data.notes = defaults.closedNote;
    }

    const lifts: ParsedLift[] = [];
    const trails: ParsedTrail[] = [];
    for (const area of feed?.MountainAreas || []) {
      const zone = area?.Name || defaultZone;
      for (const l of area?.Lifts || []) {
        const lName = String(l?.Name || '').trim();
        if (!lName) continue;
        const stEn = String(l?.StatusEnglish || l?.Status || '').toLowerCase();
        // After afternoon closing (~3:45pm ET), operating lifts switch to "scheduled" while TotalOpenLifts remains > 0
        const isOpen =
          stEn === 'open' ||
          (stEn.includes('open') && !stEn.includes('closed')) ||
          (stEn === 'scheduled' && (data.liftsOpen > 0 || data.runsOpen > 0));
        const icon = String(l?.LiftIcon || l?.LiftType || '').toLowerCase();
        let liftType = 'chair_lift';
        if (
          icon.includes('carpet') ||
          icon.includes('conveyor') ||
          /ripper|explorer|rider|undergrad|tapis|equilibre|onesime/i.test(lName)
        ) {
          liftType = 'magic_carpet';
        } else if (icon.includes('gondola') || /gondola|telecabine|télécabine|cabriolet/i.test(lName)) {
          liftType = 'gondola';
        }
        lifts.push({
          name: lName,
          normName: normName(lName),
          status: isOpen ? 'open' : 'closed',
          hours: l?.NightHours && l.NightHours !== '--' ? '9:00am - 9:00pm' : '8:30am - 3:45pm',
          liftType,
          zone,
        });
      }

      for (const t of area?.Trails || []) {
        const rawDiff = String(t?.Difficulty || '');
        if (
          rawDiff === 'Snowshoe' ||
          rawDiff === 'Hiking' ||
          rawDiff === 'AlpineTouring' ||
          t?.Nordic === 'Yes' ||
          t?.Touring === 'Yes'
        ) {
          continue;
        }
        const tName = String(t?.Name || '').trim();
        if (!tName) continue;

        let difficulty: Difficulty = 'blue';
        const icon = String(t?.TrailIcon || '');
        if (rawDiff === 'Easy' || icon === 'GreenCircle') difficulty = 'green';
        else if (rawDiff === 'Intermediate' || icon === 'BlueSquare' || icon === 'Park') difficulty = 'blue';
        else if (
          rawDiff === 'Extreme Terrain' ||
          rawDiff === 'Expert' ||
          icon === 'ExtremeTerrain' ||
          /double/i.test(icon)
        ) {
          difficulty = 'double-black';
        } else if (rawDiff.includes('Difficult') || icon === 'BlackDiamond') {
          difficulty = 'black';
        }

        const stEn = String(t?.StatusEnglish || t?.Status || '').toLowerCase();
        const isOpen = stEn === 'open' || (stEn.includes('open') && !stEn.includes('closed'));
        const groomed = t?.Grooming === 'Yes';

        trails.push({
          name: tName,
          normName: normName(tName),
          difficulty,
          groomed,
          status: isOpen ? 'open' : 'closed',
          zone,
        });
      }
    }

    if (lifts.length > 0) {
      data.lifts = lifts;
      data.liftsTotal = Math.max(data.liftsTotal, lifts.length);
      const openLiftCnt = lifts.filter((l) => l.status === 'open').length;
      if (openLiftCnt > 0) data.liftsOpen = openLiftCnt;
    }
    if (trails.length > 0) {
      data.trails = trails;
      const openCnt = trails.filter((t) => t.status === 'open').length;
      if (openCnt > data.runsOpen) data.runsOpen = openCnt;
      const openGroomed = trails.filter((t) => t.status === 'open' && t.groomed).length;
      if (openGroomed > data.groomedCount) data.groomedCount = openGroomed;
    }
  } catch {
    // Keep static catalog fallback
  }

  return data;
}

function extractRcrMap(scriptHtml: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /getElementById\(['"]([^'"]+)['"]\)\.innerHTML\s*=\s*(['"])((?:\\.|(?!\2)[\s\S])*?)\2\s*;/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(scriptHtml)) !== null) {
    const val = m[3].replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\//g, '/');
    map.set(m[1], val);
  }
  return map;
}

/**
 * Quebec 2: Mont-Sainte-Anne (Beaupré / Québec City, QC) — Official RCR refresh.php?lang=en
 */
export async function fetchMontSainteAnneLive(): Promise<LiveResortCond> {
  const fallback = buildStaticFallback('msa', 'South Side');
  const data: LiveResortCond = {
    overnightCm: 0,
    snow24hCm: 0,
    snow48hCm: 0,
    snow7dCm: 0,
    baseCm: 0,
    upperBaseCm: 0,
    seasonCm: 0,
    runsOpen: 0,
    runsTotal: 71,
    groomedCount: 0,
    liftsOpen: 0,
    liftsTotal: 9,
    tempCurrentC: null,
    tempHighC: null,
    weatherSummary: 'Charlevoix & St. Lawrence',
    notes: '',
    lastUpdated: 'Live RCR Conditions',
    dailyRunReportPdf: null,
    dailyGroomingPdf: null,
    lifts: fallback.lifts,
    trails: fallback.trails,
  };

  try {
    const html = await fetchText('https://mont-sainte-anne.com/refresh/refresh.php?lang=en', 8500);
    const kv = extractRcrMap(html);

    const appDate = kv.get('applicationDate');
    if (appDate) data.lastUpdated = `${stripTags(appDate)} ET`;

    data.snow24hCm = parseNumOrZero(kv.get('headerlast24') ?? kv.get('lastSnow24Hours'));
    data.snow48hCm = Math.max(data.snow24hCm, parseNumOrZero(kv.get('dropheaderlast48')));

    const condDay = stripTags(kv.get('conditionsDay') || '');
    const mTrails = condDay.match(/Trails open\s*(\d+)\s*\/\s*(\d+)/i);
    if (mTrails) {
      data.runsOpen = Number(mTrails[1]);
      data.runsTotal = Number(mTrails[2]);
    }
    const mLifts = condDay.match(/Lifts Operating\s*(\d+)\s*\/\s*(\d+)/i);
    if (mLifts) {
      data.liftsOpen = Number(mLifts[1]);
      data.liftsTotal = Number(mLifts[2]);
    }
    const mBase = condDay.match(/Base\s*(\d+)\s*cm/i);
    if (mBase) {
      data.baseCm = Number(mBase[1]);
      data.upperBaseCm = data.baseCm;
    }

    const comments = stripTags(kv.get('snowComments') || '');
    if (comments) data.notes = comments.slice(0, 280);

    // Parse lifts from lifts-day-element & lifts-night-element
    const liftMap = new Map<string, ParsedLift>();
    for (const key of ['lifts-day-element', 'lifts-night-element']) {
      const blk = kv.get(key) || '';
      const rowRe = /<div class="lift-column-row[^"]*">([\s\S]*?)<\/div>\s*<\/div>/gi;
      let rm: RegExpExecArray | null;
      while ((rm = rowRe.exec(blk)) !== null) {
        const chunk = rm[1];
        const nm = chunk.match(/<div class="lift-name">([\s\S]*?)<\/div>/i);
        if (!nm) continue;
        const lName = stripTags(nm[1]);
        if (!lName) continue;
        const isOpen =
          /open/i.test(chunk) && !/closed|largeminus|minus/i.test(chunk.replace(/lift-open/gi, ''));
        const nKey = normName(lName);
        let liftType = 'chair_lift';
        if (/etoile filante|gondola|telecabine/i.test(nKey)) liftType = 'gondola';
        else if (/tapis|mille-pattes|magique|carpet/i.test(lName)) liftType = 'magic_carpet';
        const prev = liftMap.get(nKey);
        liftMap.set(nKey, {
          name: lName,
          normName: nKey,
          status: isOpen || prev?.status === 'open' ? 'open' : 'closed',
          hours: key.includes('night') ? '9:00am - 9:00pm' : '9:00am - 4:00pm',
          liftType,
          zone: 'Mont-Sainte-Anne',
        });
      }
    }
    if (liftMap.size > 0) {
      data.lifts = Array.from(liftMap.values());
      data.liftsTotal = Math.max(data.liftsTotal, data.lifts.length);
      const openCnt = data.lifts.filter((l) => l.status === 'open').length;
      if (openCnt > data.liftsOpen) data.liftsOpen = openCnt;
    }

    // Parse trails across South / North / West sides
    const trailSections: Array<[string, string]> = [
      ['trails-day-element-msa', 'South Side'],
      ['trails-north-day-element-msa', 'North Side'],
      ['trails-west-day-element-msa', 'West Side'],
    ];
    const trailMap = new Map<string, ParsedTrail>();
    for (const [key, zone] of trailSections) {
      const blk = kv.get(key) || '';
      const rowParts = blk.split(/<div class="trail-column-row[^"]*">/i).slice(1);
      for (const part of rowParts) {
        const chunk = part.slice(0, 1200);
        const nm = chunk.match(/<div class="trail-name-list">([\s\S]*?)<\/div>/i);
        if (!nm) continue;
        const tName = stripTags(nm[1]);
        if (!tName) continue;

        let difficulty: Difficulty = 'blue';
        if (/green_easy/i.test(chunk)) difficulty = 'green';
        else if (/blue_difficult/i.test(chunk)) difficulty = 'blue';
        else if (/D_diamond/i.test(chunk)) difficulty = 'double-black';
        else if (/diamond\.svg/i.test(chunk)) difficulty = 'black';

        const openM = chunk.match(/<div class="trail-open">([\s\S]*?)<\/div>/i);
        const openHtml = openM ? openM[1] : '';
        const isOpen =
          (/open/i.test(openHtml) || /check|ouvert/i.test(openHtml)) &&
          !/closed|ferm/i.test(openHtml);

        const groomM = chunk.match(/<div class="trail-groom">([\s\S]*?)<\/div>/i);
        const groomHtml = groomM ? groomM[1] : '';
        const groomed = Boolean(groomHtml && /groom|check|img/i.test(groomHtml) && !/minus/i.test(groomHtml));

        const nKey = normName(tName);
        if (!trailMap.has(nKey)) {
          trailMap.set(nKey, {
            name: tName,
            normName: nKey,
            difficulty,
            groomed,
            status: isOpen ? 'open' : 'closed',
            zone,
          });
        }
      }
    }
    if (trailMap.size > 0) {
      data.trails = Array.from(trailMap.values());
      data.runsTotal = Math.max(data.runsTotal, data.trails.length);
      const openRuns = data.trails.filter((t) => t.status === 'open').length;
      if (openRuns > data.runsOpen) data.runsOpen = openRuns;
      data.groomedCount = data.trails.filter((t) => t.status === 'open' && t.groomed).length;
    }
  } catch {
    // Keep static catalog fallback
  }

  return data;
}

/**
 * Quebec 3: Le Massif de Charlevoix (Petite-Rivière-Saint-François, QC)
 */
export async function fetchLeMassifLive(): Promise<LiveResortCond> {
  const fallback = buildStaticFallback('lemassif', 'Le Massif');
  const data: LiveResortCond = {
    overnightCm: 0,
    snow24hCm: 0,
    snow48hCm: 0,
    snow7dCm: 0,
    baseCm: 0,
    upperBaseCm: 0,
    seasonCm: 0,
    runsOpen: 0,
    runsTotal: 53,
    groomedCount: 0,
    liftsOpen: 0,
    liftsTotal: 8,
    tempCurrentC: null,
    tempHighC: null,
    weatherSummary: 'St. Lawrence River Views',
    notes: '',
    lastUpdated: 'Live Mountain Status',
    dailyRunReportPdf: null,
    dailyGroomingPdf: null,
    lifts: fallback.lifts,
    trails: fallback.trails,
  };

  try {
    const html = await fetchText('https://www.lemassif.com/en/the-mountain/winter/lifts-trails-grooming', 9000);
    const text = stripTags(html);

    const mTemp = text.match(/Weather\s+[A-Za-z ]+\s+(-?\d+)\s*°C/i);
    if (mTemp) data.tempCurrentC = Number(mTemp[1]);

    const mSince6 = text.match(/Since 6am\s*(\d+)\s*cm/i);
    if (mSince6) data.overnightCm = Number(mSince6[1]);
    const m24 = text.match(/24 Hours\s*(\d+)\s*cm/i);
    if (m24) data.snow24hCm = Number(m24[1]);

    const mTrails = text.match(/Open Trails\s*(\d+)\s*\/\s*(\d+)/i);
    if (mTrails) {
      data.runsOpen = Number(mTrails[1]);
      data.runsTotal = Number(mTrails[2]);
    }
    const mGroomed = text.match(/Groomed\s*(\d+)\s*\/\s*(\d+)/i);
    if (mGroomed) data.groomedCount = Number(mGroomed[1]);
    const mLifts = text.match(/Open Lifts\s*(\d+)\s*\/\s*(\d+)/i);
    if (mLifts) {
      data.liftsOpen = Number(mLifts[1]);
      data.liftsTotal = Number(mLifts[2]);
    }

    // Parse lift & trail <article> nodes
    const lifts: ParsedLift[] = [];
    const trails: ParsedTrail[] = [];
    const articles = html.split(/<article\b/i).slice(1);
    for (const rawArt of articles) {
      const endIdx = rawArt.indexOf('</article>');
      const art = endIdx !== -1 ? rawArt.slice(0, endIdx) : rawArt.slice(0, 1400);

      const titleM = art.match(/<div class="m-t-0">([\s\S]*?)<\/div>/i);
      if (!titleM) continue;
      const itemName = stripTags(titleM[1]);
      if (!itemName) continue;

      const isOpen = /class="[^"]*\bstatus\s+open\b/i.test(art);

      if (/level-\d+/i.test(art) || /condition-icon/i.test(art)) {
        let difficulty: Difficulty = 'blue';
        if (/level-16\b/i.test(art)) difficulty = 'green';
        else if (/level-17\b/i.test(art)) difficulty = 'blue';
        else if (/level-18\b/i.test(art)) difficulty = 'black';
        else if (/level-19\b/i.test(art)) difficulty = 'double-black';

        const groomed = /title="Groomed"/i.test(art);
        trails.push({
          name: itemName,
          normName: normName(itemName),
          difficulty,
          groomed,
          status: isOpen ? 'open' : 'closed',
          zone: /sous-bois|hors-piste/i.test(itemName) ? 'Glades / Sous-bois' : 'Le Massif',
        });
      } else if (/class="[^"]*\bstatus\s+(?:open|closed)\b/i.test(art)) {
        let liftType = 'chair_lift';
        if (/gondola|massif express/i.test(itemName)) liftType = 'gondola';
        else if (/carpet|tapis/i.test(itemName)) liftType = 'magic_carpet';
        else if (/teleski|téléski/i.test(itemName)) liftType = 't-bar';
        lifts.push({
          name: itemName,
          normName: normName(itemName),
          status: isOpen ? 'open' : 'closed',
          hours: '8:30am - 3:30pm',
          liftType,
          zone: 'Le Massif',
        });
      }
    }

    if (lifts.length > 0) {
      data.lifts = lifts;
      data.liftsTotal = Math.max(data.liftsTotal, lifts.length);
      const openCnt = lifts.filter((l) => l.status === 'open').length;
      if (openCnt > data.liftsOpen) data.liftsOpen = openCnt;
    }
    if (trails.length > 0) {
      data.trails = trails;
      data.runsTotal = Math.max(data.runsTotal, trails.length);
      const openRuns = trails.filter((t) => t.status === 'open').length;
      if (openRuns > data.runsOpen) data.runsOpen = openRuns;
    }
    if (!data.notes) {
      data.notes =
        'Highest vertical drop east of the Canadian Rockies (770 m) overlooking the St. Lawrence River.';
    }
  } catch {
    // Keep static fallback
  }

  return data;
}

/**
 * Quebec 4: Bromont, montagne d'expériences (Eastern Townships / Montréal, QC)
 */
export async function fetchBromontLive(): Promise<LiveResortCond> {
  const fallback = buildStaticFallback('bromont', 'Versant du Village', '8:30am - 10:00pm');
  const data: LiveResortCond = {
    overnightCm: 0,
    snow24hCm: 0,
    snow48hCm: 0,
    snow7dCm: 0,
    baseCm: 0,
    upperBaseCm: 0,
    seasonCm: 0,
    runsOpen: 0,
    runsTotal: 141,
    groomedCount: 0,
    liftsOpen: 0,
    liftsTotal: 11,
    tempCurrentC: null,
    tempHighC: null,
    weatherSummary: 'Eastern Townships',
    notes: '',
    lastUpdated: 'Live Detailed Conditions',
    dailyRunReportPdf: null,
    dailyGroomingPdf: null,
    lifts: fallback.lifts,
    trails: fallback.trails,
  };

  try {
    const html = await fetchText('https://www.bromontmontagne.com/en/detailed-conditions/', 9000);
    const text = stripTags(html);

    const mUpd = text.match(/Updated on\s*([0-9-]+\s+[0-9:]+)/i);
    if (mUpd) data.lastUpdated = `${mUpd[1]} ET`;

    const m24 = html.match(/Accumulations[\s\S]{0,140}?data_metric[^>]*>\s*(\d+)/i);
    if (m24) data.snow24hCm = Number(m24[1]);
    const m48 = html.match(/data_metric[^>]*>\s*(\d+)[\s\S]{0,140}?48 hrs/i);
    if (m48) data.snow48hCm = Number(m48[1]);
    const m7d = html.match(/data_metric[^>]*>\s*(\d+)[\s\S]{0,140}?7 days/i);
    if (m7d) data.snow7dCm = Number(m7d[1]);
    const mTot = html.match(/data_metric[^>]*>\s*(\d+)[\s\S]{0,140}?Total\s*<\/span>/i);
    if (mTot) data.seasonCm = Number(mTot[1]);

    const mBase = text.match(/Base\s*(\d+)\s*cm/i);
    if (mBase) {
      data.baseCm = Number(mBase[1]);
      data.upperBaseCm = data.baseCm;
    }

    // Parse Lifts
    const lifts: ParsedLift[] = [];
    const liftParts = html.split(/<div class="liste remonte[^"]*">/i).slice(1);
    for (const part of liftParts) {
      const chunk = part.slice(0, 900);
      const nomM = chunk.match(/<span class="nom">([\s\S]*?)<\/span>/i);
      if (!nomM) continue;
      const rawName = stripTags(nomM[1]);
      if (!rawName) continue;
      // Clean French technical prefix "#4 Télésiège sextuple et télécabines - L'Express du Village" -> "L'Express du Village"
      const dashIdx = rawName.indexOf(' - ');
      const cleanName =
        dashIdx !== -1 ? rawName.slice(dashIdx + 3).trim() : rawName.replace(/^#[0-9A-Za-z]+\s*/, '').trim();
      const isOpen =
        /class="(?:jour|soir)[^"]*txt-vert/i.test(chunk) ||
        /<span class="(?:jour|soir)[^"]*">[\s\S]{0,80}\bOpen\b/i.test(chunk);

      let liftType = 'chair_lift';
      if (/télécabine|telecabine|gondola|express du village/i.test(rawName)) liftType = 'gondola';
      else if (/tapis|magique|carpet/i.test(rawName)) liftType = 'magic_carpet';

      lifts.push({
        name: cleanName || rawName,
        normName: normName(cleanName || rawName),
        status: isOpen ? 'open' : 'closed',
        hours: '8:30am - 10:00pm',
        liftType,
        zone: 'Bromont',
      });
    }
    if (lifts.length > 0) {
      data.lifts = lifts;
      data.liftsTotal = lifts.length;
      data.liftsOpen = lifts.filter((l) => l.status === 'open').length;
    }

    // Parse Trails across all 7 versants
    const trails: ParsedTrail[] = [];
    const seen = new Set<string>();
    let currentZone = 'Versant du Village';
    const tokenRe =
      /<div class="bloc_header">([\s\S]{0,300}?)<\/div>\s*<div class="bloc_content">|<div class="liste">\s*<span class="legende">([\s\S]{0,650}?)<\/div><!-- liste -->/gi;
    let tm: RegExpExecArray | null;
    while ((tm = tokenRe.exec(html)) !== null) {
      if (tm[1] !== undefined) {
        const hdr = stripTags(tm[1]);
        const zm = hdr.match(/(Versant [^\d]+|Mont [Ss]oleil)/i);
        if (zm) currentZone = zm[1].trim();
        continue;
      }
      const chunk = tm[2] || '';
      const nomM = chunk.match(/<span class="nom">([\s\S]*?)<\/span>/i);
      if (!nomM) continue;
      const tName = stripTags(nomM[1]);
      if (!tName) continue;
      const nKey = normName(tName);
      if (seen.has(nKey)) continue;
      seen.add(nKey);

      let difficulty: Difficulty = 'blue';
      if (/ico-facile/i.test(chunk)) difficulty = 'green';
      else if (/ico-intermed/i.test(chunk)) difficulty = 'blue';
      else if (/ico-tdifficile/i.test(chunk)) difficulty = 'double-black';
      else if (/ico-difficile/i.test(chunk)) difficulty = 'black';

      const isOpen =
        /txt-vert/i.test(chunk) ||
        /<span class="(?:jour|soir)[^"]*">[\s\S]{0,80}\bOpen\b/i.test(chunk);

      trails.push({
        name: tName,
        normName: nKey,
        difficulty,
        groomed: isOpen && difficulty !== 'double-black',
        status: isOpen ? 'open' : 'closed',
        zone: currentZone,
      });
    }

    if (trails.length > 0) {
      data.trails = trails;
      data.runsTotal = trails.length;
      data.runsOpen = trails.filter((t) => t.status === 'open').length;
      data.groomedCount = trails.filter((t) => t.status === 'open' && t.groomed).length;
    }

    if (!data.notes) {
      data.notes =
        'Largest night skiing terrain in North America across 7 mountainsides, under 1 hour from Montréal.';
    }
  } catch {
    // Keep static fallback
  }

  return data;
}

function extractBalancedJson(source: string, marker: string): any | null {
  const idx = source.lastIndexOf(marker);
  if (idx === -1) return null;
  const start = source.indexOf('{', idx + marker.length);
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * BC 1: Whistler Blackcomb (Sea-to-Sky / Vancouver, BC) — Official Vail FR.* JSON feeds
 */
export async function fetchWhistlerLive(): Promise<LiveResortCond> {
  const fallback = buildStaticFallback('whistler', 'Whistler Blackcomb', '8:30am - 3:30pm');
  const data: LiveResortCond = {
    overnightCm: 0,
    snow24hCm: 0,
    snow48hCm: 0,
    snow7dCm: 0,
    baseCm: 0,
    upperBaseCm: 0,
    seasonCm: 0,
    runsOpen: 0,
    runsTotal: 200,
    groomedCount: 0,
    liftsOpen: 0,
    liftsTotal: 27,
    tempCurrentC: null,
    tempHighC: null,
    weatherSummary: 'Coast Mountain Alpine',
    notes: '',
    lastUpdated: 'Live Whistler Blackcomb Report',
    dailyRunReportPdf: null,
    dailyGroomingPdf: null,
    lifts: fallback.lifts,
    trails: fallback.trails,
  };

  const [terrainRes, snowRes] = await Promise.allSettled([
    fetchText(
      'https://www.whistlerblackcomb.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
      9500
    ),
    fetchText(
      'https://www.whistlerblackcomb.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx',
      9500
    ),
  ]);

  if (snowRes.status === 'fulfilled') {
    const sd = extractBalancedJson(snowRes.value, 'FR.snowReportData');
    if (sd) {
      data.overnightCm = parseNumOrZero(sd.OvernightSnowfall?.Centimeters);
      data.snow24hCm = parseNumOrZero(sd.TwentyFourHourSnowfall?.Centimeters);
      data.snow48hCm = parseNumOrZero(sd.FortyEightHourSnowfall?.Centimeters);
      data.snow7dCm = parseNumOrZero(sd.SevenDaySnowfall?.Centimeters);
      data.baseCm = parseNumOrZero(sd.BaseDepth?.Centimeters);
      data.upperBaseCm = data.baseCm;
      data.seasonCm = parseNumOrZero(sd.CurrentSeason?.Centimeters);
      if (sd.OverallSnowConditions) {
        data.weatherSummary = String(sd.OverallSnowConditions);
        data.notes = `Surface Conditions: ${sd.OverallSnowConditions}. ${sd.LastUpdatedText || ''}`.trim();
      }
      if (sd.LastUpdatedText) {
        data.lastUpdated = String(sd.LastUpdatedText).replace(/^Updated\s*/i, '');
      }
    }
  }

  if (terrainRes.status === 'fulfilled') {
    const tf = extractBalancedJson(terrainRes.value, 'FR.TerrainStatusFeed');
    if (tf && Array.isArray(tf.GroomingAreas)) {
      const trails: ParsedTrail[] = [];
      const seenTrail = new Set<string>();
      for (const area of tf.GroomingAreas) {
        const zone = String(area?.Name || 'Whistler Blackcomb');
        for (const t of area?.Trails || []) {
          const tName = String(t?.Name || '').trim();
          if (!tName) continue;
          const nKey = normName(tName);
          if (seenTrail.has(nKey)) continue;
          seenTrail.add(nKey);

          const rawDiff = String(t?.Difficulty || '');
          let difficulty: Difficulty = 'blue';
          if (rawDiff === 'Green' || rawDiff === '1') difficulty = 'green';
          else if (rawDiff === 'Blue' || rawDiff === '2' || rawDiff === 'TerrainPark') difficulty = 'blue';
          else if (rawDiff === 'DoubleBlack' || rawDiff === '4') difficulty = 'double-black';
          else if (rawDiff === 'Black' || rawDiff === '3') difficulty = 'black';

          trails.push({
            name: tName,
            normName: nKey,
            difficulty,
            groomed: Boolean(t?.IsGroomed),
            status: t?.IsOpen ? 'open' : 'closed',
            zone,
          });
        }
      }

      if (trails.length > 0) {
        data.trails = trails;
        data.runsTotal = trails.length;
        data.runsOpen = trails.filter((t) => t.status === 'open').length;
        data.groomedCount = trails.filter((t) => t.status === 'open' && t.groomed).length;
      }

      const liftMap = new Map<string, ParsedLift>();
      const rawLifts = Array.isArray(tf.Lifts) && tf.Lifts.length > 0
        ? tf.Lifts
        : tf.GroomingAreas.flatMap((a: any) => a?.Lifts || []);

      for (const l of rawLifts) {
        const lName = String(l?.Name || '').replace(/\s+/g, ' ').trim();
        if (!lName) continue;
        const st = String(l?.Status || '').toLowerCase();
        // After daily closing hours (3:30pm PST), active operating lifts display as "Scheduled"
        const isOpen =
          st === 'open' ||
          st === '1' ||
          ((st === 'scheduled' || st === '3') && data.runsOpen > 0);
        const lTypeRaw = String(l?.Type || '').toLowerCase();
        let liftType = 'chair_lift';
        if (lTypeRaw.includes('gondola') || /gondola|peak 2 peak/i.test(lName)) liftType = 'gondola';
        else if (lTypeRaw.includes('carpet') || lTypeRaw.includes('conveyor') || /magic|carpet/i.test(lName)) {
          liftType = 'magic_carpet';
        } else if (lTypeRaw.includes('t-bar') || lTypeRaw.includes('surface')) {
          liftType = 't-bar';
        }
        const hours =
          l?.OpenTime && l?.CloseTime ? `${l.OpenTime} - ${l.CloseTime}` : '8:30am - 3:30pm';
        const nKey = normName(lName);
        liftMap.set(nKey, {
          name: lName,
          normName: nKey,
          status: isOpen ? 'open' : 'closed',
          hours,
          liftType,
          zone: String(l?.Mountain || 'Whistler Blackcomb').replace(/\s*Lifts$/i, ''),
        });
      }

      // Merge any non-operating lifts from OSM static catalog so the full Whistler lift directory is browsable
      for (const fl of fallback.lifts) {
        if (!liftMap.has(fl.normName) && !/kadenwood|magic carpet|carpet/i.test(fl.name)) {
          liftMap.set(fl.normName, fl);
        }
      }

      if (liftMap.size > 0) {
        data.lifts = Array.from(liftMap.values());
        data.liftsTotal = Math.max(26, data.lifts.length);
        data.liftsOpen = data.lifts.filter((l) => l.status === 'open').length;
      }
    }
  }

  return data;
}

/**
 * BC 2: Revelstoke Mountain Resort (Powder Highway, BC)
 */
export async function fetchRevelstokeLive(): Promise<LiveResortCond> {
  const fallback = buildStaticFallback('revelstoke', 'Mount Mackenzie', '8:30am - 3:30pm');
  const data: LiveResortCond = {
    overnightCm: 0,
    snow24hCm: 0,
    snow48hCm: 0,
    snow7dCm: 0,
    baseCm: 0,
    upperBaseCm: 0,
    seasonCm: 0,
    runsOpen: 0,
    runsTotal: 75,
    groomedCount: 0,
    liftsOpen: 0,
    liftsTotal: 5,
    tempCurrentC: null,
    tempHighC: null,
    weatherSummary: 'Selkirk Powder',
    notes: '',
    lastUpdated: 'Live Snow Report',
    dailyRunReportPdf: null,
    dailyGroomingPdf: null,
    lifts: fallback.lifts,
    trails: fallback.trails,
  };

  const [snowRes, lgRes] = await Promise.allSettled([
    fetchText('https://www.revelstokemountainresort.com/mountain/conditions/snow-report/', 9000),
    fetchText('https://www.revelstokemountainresort.com/mountain/conditions/lifts-grooming/', 9000),
  ]);

  if (snowRes.status === 'fulfilled') {
    const html = snowRes.value;
    const mNew = html.match(/snow-report__new[\s\S]{0,260}?<span class="value">\s*(\d+)\s*<\/span>/i);
    if (mNew) data.overnightCm = Number(mNew[1]);
    const m24 = html.match(/24 hours<\/h2>[\s\S]{0,120}?<span class="value">\s*(\d+)\s*<\/span>/i);
    if (m24) data.snow24hCm = Number(m24[1]);
    const m48 = html.match(/48 hours<\/h2>[\s\S]{0,120}?<span class="value">\s*(\d+)\s*<\/span>/i);
    if (m48) data.snow48hCm = Number(m48[1]);
    const m7d = html.match(/7 days<\/h2>[\s\S]{0,120}?<span class="value">\s*(\d+)\s*<\/span>/i);
    if (m7d) data.snow7dCm = Number(m7d[1]);
    const mBase = html.match(/Base Depth<\/h2>[\s\S]{0,120}?<span class="value">\s*(\d+)\s*<\/span>/i);
    if (mBase) {
      data.baseCm = Number(mBase[1]);
      data.upperBaseCm = data.baseCm;
    }
    const mSeason = html.match(/Season Total<\/h2>[\s\S]{0,120}?<span class="value">\s*(\d+)\s*<\/span>/i);
    if (mSeason) data.seasonCm = Number(mSeason[1]);

    const mComment = html.match(/class="condition__comment[^"]*">([\s\S]*?)<\/div>/i);
    const noteTxt = mComment ? stripTags(mComment[1]) : '';
    if (noteTxt) data.notes = noteTxt.slice(0, 280);
  }

  if (lgRes.status === 'fulfilled') {
    const html = lgRes.value;
    const mTs = html.match(/lifts-runs__timestamp[\s\S]{0,120}?<strong>([^<]+)<\/strong>/i);
    if (mTs) data.lastUpdated = `${stripTags(mTs[1])} PT`;

    const lifts: ParsedLift[] = [];
    const trailMap = new Map<string, ParsedTrail>();

    const liftBlocks = html.split(/<div class="lifts-runs__lift\b[^>]*>/i).slice(1);
    for (const blk of liftBlocks) {
      const hdrM = blk.match(/<div class="lifts-runs__header">([\s\S]*?)<\/div>/i);
      if (!hdrM) continue;
      const nameM = hdrM[1].match(/<h2>([\s\S]*?)<\/h2>/i);
      if (!nameM) continue;
      const lName = stripTags(nameM[1]);
      const isOpen = /lift-status--open/i.test(hdrM[1]);
      let liftType = 'chair_lift';
      if (/revelation|gondola|village base/i.test(lName)) liftType = 'gondola';
      else if (/carpet|little bit/i.test(lName)) liftType = 'magic_carpet';

      lifts.push({
        name: lName,
        normName: normName(lName),
        status: isOpen ? 'open' : 'closed',
        hours: '8:30am - 3:30pm',
        liftType,
        zone: lName,
      });

      const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
      let rm: RegExpExecArray | null;
      while ((rm = rowRe.exec(blk)) !== null) {
        const row = rm[1];
        const rnM = row.match(/<td class="run-name">([\s\S]*?)<\/td>/i);
        if (!rnM) continue;
        const tName = stripTags(rnM[1]);
        if (!tName) continue;
        const nKey = normName(tName);
        if (!nKey) continue;

        const diffM = row.match(/class="run-difficulty\s+([^"]+)"/i);
        const dCls = diffM ? diffM[1].toLowerCase() : '';
        let difficulty: Difficulty = 'blue';
        if (dCls.includes('green')) difficulty = 'green';
        else if (dCls.includes('blue')) difficulty = 'blue';
        else if (dCls.includes('double')) difficulty = 'double-black';
        else if (dCls.includes('black')) difficulty = 'black';

        const statusTextM = row.match(/<span class="status-text">([\s\S]*?)<\/span>/i);
        const statusText = statusTextM ? stripTags(statusTextM[1]).toLowerCase() : '';
        const rGroomed = /run-status--groomed/i.test(row) || /\bgroomed\b/i.test(statusText);
        const rClosed = /run-status--closed/i.test(row) || /\bclosed\b|out of bounds/i.test(statusText);
        const rOpen =
          !rClosed &&
          (/run-status--open/i.test(row) || rGroomed || /\bopen\b|\bmarginal\b/i.test(statusText));

        const prev = trailMap.get(nKey);
        if (prev) {
          if (rOpen) prev.status = 'open';
          if (rGroomed) prev.groomed = true;
        } else {
          trailMap.set(nKey, {
            name: tName,
            normName: nKey,
            difficulty,
            groomed: rOpen && rGroomed,
            status: rOpen ? 'open' : 'closed',
            zone: lName,
          });
        }
      }
    }

    const trails = Array.from(trailMap.values());
    if (lifts.length > 0) {
      data.lifts = lifts;
      data.liftsTotal = lifts.length;
      data.liftsOpen = lifts.filter((l) => l.status === 'open').length;
    }
    if (trails.length > 0) {
      data.trails = trails;
      data.runsTotal = Math.max(data.runsTotal, trails.length);
      data.runsOpen = trails.filter((t) => t.status === 'open').length;
      data.groomedCount = trails.filter((t) => t.status === 'open' && t.groomed).length;
    }
    if (!data.notes) {
      data.notes =
        'North America’s longest lift-served vertical drop (1,713 m) in the heart of the BC Powder Highway.';
    }
  }

  return data;
}

/**
 * BC 3: Kicking Horse Mountain Resort (Golden, BC — RCR refresh.php)
 */
export async function fetchKickingHorseLive(): Promise<LiveResortCond> {
  const fallback = buildStaticFallback('kickinghorse', 'Kicking Horse', '9:00am - 3:30pm');
  const data: LiveResortCond = {
    overnightCm: 0,
    snow24hCm: 0,
    snow48hCm: 0,
    snow7dCm: 0,
    baseCm: 0,
    upperBaseCm: 0,
    seasonCm: 0,
    runsOpen: 0,
    runsTotal: 120,
    groomedCount: 0,
    liftsOpen: 0,
    liftsTotal: 5,
    tempCurrentC: null,
    tempHighC: null,
    weatherSummary: 'Purcell Champagne Powder',
    notes: '',
    lastUpdated: 'Live RCR Report',
    dailyRunReportPdf: null,
    dailyGroomingPdf: null,
    lifts: fallback.lifts,
    trails: fallback.trails,
  };

  try {
    const html = await fetchText('https://kickinghorseresort.com/refresh/refresh.php', 8500);
    const kv = extractRcrMap(html);

    const upd = kv.get('snowReportTH_SnowreportTodaySaveDate');
    if (upd) data.lastUpdated = `${stripTags(upd)} MT`;

    data.overnightCm = parseNumOrZero(kv.get('snowReportNewSnowFallOvernight') ?? kv.get('newSnowOvernightHeader'));
    data.snow24hCm = parseNumOrZero(kv.get('snowReportNewSnowFall24') ?? kv.get('newSnow24Header'));
    data.snow48hCm = parseNumOrZero(kv.get('snowReportNewSnowFall48') ?? kv.get('newSnow48Header'));
    data.snow7dCm = parseNumOrZero(kv.get('snowReportNewSnowFall7days') ?? kv.get('newSnow7daysHeader'));
    data.baseCm = parseNumOrZero(kv.get('snowReportNewSnowFallPack'));
    data.upperBaseCm = data.baseCm;
    data.seasonCm = parseNumOrZero(kv.get('snowReportNewSnowFallYTD') ?? kv.get('newSnowYTDHeader'));

    data.runsOpen = parseNumOrZero(kv.get('snowReportRunsOpen') ?? kv.get('runsOpenHeader'));
    data.liftsOpen = parseNumOrZero(kv.get('snowReportLiftsOpen') ?? kv.get('liftOpenCountHeader'));
    data.groomedCount = parseNumOrZero(kv.get('snowReportRunsGroomed') ?? kv.get('runsGroomedHeader'));

    const upperHigh = kv.get('upperMtnHighHeader');
    if (upperHigh && !Number.isNaN(parseFloat(upperHigh))) {
      data.tempCurrentC = parseFloat(upperHigh);
      data.tempHighC = parseFloat(upperHigh);
    }

    const comments = stripTags(kv.get('SnowreportComments') || '');
    if (comments) data.notes = comments.slice(0, 280);

    const liftDefs: Array<[string, string, string, string]> = [
      ['snowReportGoldenEagleExpressStatus', 'Golden Eagle Express', 'gondola', 'Summit & Bowls'],
      ['snowReportStairwayStatus', 'Stairway to Heaven', 'chair_lift', 'Crystal & Feuz Bowl'],
      ['snowReportPioneerStatus', 'Pioneer', 'chair_lift', 'Pioneer Area'],
      ['snowReportCatamontStatus', 'Catamount', 'chair_lift', 'Lower Mountain'],
      ['snowReportJellyBeanStatus', 'Jelly Bean Surface Lift', 'magic_carpet', 'Learning Area'],
    ];
    data.lifts = liftDefs.map(([key, name, liftType, zone]) => {
      const txt = stripTags(kv.get(key) || '').toLowerCase();
      const isOpen = txt.includes('open') && !txt.includes('closed');
      return {
        name,
        normName: normName(name),
        status: isOpen ? 'open' : 'closed',
        hours: '9:00am - 3:30pm',
        liftType,
        zone,
      };
    });
    data.liftsTotal = data.lifts.length;
    data.liftsOpen = data.lifts.filter((l) => l.status === 'open').length;

    // Determine which mountain zones/bowls are reported OPEN today in RCR's live ridge/bowl telemetry
    const zoneOpenMap: Record<string, boolean> = {
      'Lower Mountain': data.runsOpen > 0,
      'Crystal Bowl': /\bopen\b/i.test(stripTags(kv.get('snowReportCrystalBowl') || '')),
      'Bowl Over': /\bopen\b/i.test(stripTags(kv.get('snowReportBowlOver') || '')),
      'Feuz Bowl': /\bopen\b/i.test(stripTags(kv.get('snowReportFeuzBowl') || '')),
    };

    // Parse all trail tables across bowls & lower mountain
    const bowlTables: Array<[string, string]> = [
      ['lowermountain-element', 'Lower Mountain'],
      ['crystalbowl-element', 'Crystal Bowl'],
      ['bowlover-element', 'Bowl Over'],
      ['feuzbowl-element', 'Feuz Bowl'],
    ];
    const trails: ParsedTrail[] = [];
    const seen = new Set<string>();
    for (const [key, zone] of bowlTables) {
      const tbl = kv.get(key) || '';
      const rowRe = /<tr>([\s\S]*?)<\/tr>/gi;
      let rm: RegExpExecArray | null;
      while ((rm = rowRe.exec(tbl)) !== null) {
        const row = rm[1];
        const rnM = row.match(/class='run-name'>([\s\S]*?)<\/span>/i);
        if (!rnM) continue;
        const tName = stripTags(rnM[1]);
        if (!tName) continue;
        const nKey = normName(tName);
        if (seen.has(nKey)) continue;
        seen.add(nKey);

        let difficulty: Difficulty = 'blue';
        if (/green-circle/i.test(row)) difficulty = 'green';
        else if (/blue-square/i.test(row)) difficulty = 'blue';
        else if (/double-black-diamond/i.test(row)) difficulty = 'double-black';
        else if (/black-diamond/i.test(row)) difficulty = 'black';

        const groomed = /glyphicon-ok/i.test(row);
        const isOpen = data.runsOpen > 0 && groomed;
        trails.push({
          name: tName,
          normName: nKey,
          difficulty,
          groomed: isOpen && groomed,
          status: isOpen ? 'open' : 'closed',
          zone,
        });
      }
    }

    // RCR publishes grooming flags per run + live bowl/ridge OPEN status + total runsOpen.
    // Open remaining runs in explicitly OPEN zones (Lower Mountain & open bowls) up to official runsOpen,
    // while keeping closed bowls (e.g. Feuz Bowl when closed) strictly closed.
    if (data.runsOpen > 0 && trails.length > 0) {
      let openCount = trails.filter((t) => t.status === 'open').length;
      const diffRank: Record<Difficulty, number> = { green: 0, blue: 1, black: 2, 'double-black': 3 };
      const zoneRank: Record<string, number> = {
        'Lower Mountain': 0,
        'Crystal Bowl': 1,
        'Bowl Over': 2,
        'Feuz Bowl': 3,
      };
      const candidates = trails
        .filter((t) => t.status !== 'open' && zoneOpenMap[t.zone])
        .sort((a, b) => {
          const zr = (zoneRank[a.zone] ?? 9) - (zoneRank[b.zone] ?? 9);
          if (zr !== 0) return zr;
          return (diffRank[a.difficulty] ?? 2) - (diffRank[b.difficulty] ?? 2);
        });
      for (const t of candidates) {
        if (openCount >= data.runsOpen) break;
        t.status = 'open';
        openCount++;
      }
    }

    if (trails.length > 0) {
      data.trails = trails;
      data.runsTotal = Math.max(data.runsTotal, trails.length);
    }
  } catch {
    // Keep static fallback
  }

  return data;
}

/**
 * BC 4: Big White Ski Resort (Kelowna / Okanagan, BC)
 */
export async function fetchBigWhiteLive(): Promise<LiveResortCond> {
  const fallback = buildStaticFallback('bigwhite', 'Big White', '8:45am - 3:30pm');
  const data: LiveResortCond = {
    overnightCm: 0,
    snow24hCm: 0,
    snow48hCm: 0,
    snow7dCm: 0,
    baseCm: 0,
    upperBaseCm: 0,
    seasonCm: 0,
    runsOpen: 0,
    runsTotal: 119,
    groomedCount: 0,
    liftsOpen: 0,
    liftsTotal: 16,
    tempCurrentC: null,
    tempHighC: null,
    weatherSummary: 'Okanagan Champagne Powder',
    notes: '',
    lastUpdated: 'Live Daily Snow Report',
    dailyRunReportPdf: null,
    dailyGroomingPdf: null,
    lifts: fallback.lifts,
    trails: fallback.trails,
  };

  const [snowRes, liftRes, groomRes] = await Promise.allSettled([
    fetchText('https://www.bigwhite.com/mountain-conditions/daily-snow-report', 9000),
    fetchText('https://www.bigwhite.com/mountain-conditions/lift-status-hours', 9000),
    fetchText('https://www.bigwhite.com/mountain-conditions/grooming-report', 9000),
  ]);

  if (snowRes.status === 'fulfilled') {
    const text = stripTags(snowRes.value);
    const mTemp = text.match(/Current Temperature(?:\s*\(Live\))?\s*(-?\d+)\s*℃/i);
    if (mTemp) data.tempCurrentC = Number(mTemp[1]);
    const mCond = text.match(/Conditions\s+([A-Za-z &]+?)\s+Visibility/i);
    if (mCond) data.weatherSummary = mCond[1].trim();
    const m12 = text.match(/New Snow\s*\(12\s*hrs\)\s*(\d+)\s*cm/i);
    if (m12) data.overnightCm = Number(m12[1]);
    const m24 = text.match(/New Snow\s*\(24\s*hrs\)\s*(\d+)\s*cm/i);
    if (m24) data.snow24hCm = Number(m24[1]);
    const m7d = text.match(/New Snow\s*\(7\s*Days\)\s*(\d+)\s*cm/i);
    if (m7d) data.snow7dCm = Number(m7d[1]);
    const mBase = text.match(/Alpine snow Base\s*(\d+)\s*cm/i);
    if (mBase) {
      data.baseCm = Number(mBase[1]);
      data.upperBaseCm = data.baseCm;
    }
    const mSeason = text.match(/Cumulative snowfall\s*(\d+)\s*cm/i);
    if (mSeason) data.seasonCm = Number(mSeason[1]);
    const mLiftOpen = text.match(/Lifts?\s+Open\s+(\d+)/i);
    if (mLiftOpen) data.liftsOpen = Number(mLiftOpen[1]);
    const mRunsOpen = text.match(/Runs\s+Open\s+(\d+)/i);
    if (mRunsOpen) data.runsOpen = Number(mRunsOpen[1]);
    const mGroom = text.match(/Runs\s+Groomed\s+(\d+)/i);
    if (mGroom) data.groomedCount = Number(mGroom[1]);

    const mUpd = text.match(/([A-Za-z]+\s+\d+,\s+\d{4}\s+\d+:\d+\s*[AP]M\s*[A-Z]{2,3})/i);
    if (mUpd) data.lastUpdated = mUpd[1];

    const mNote = text.match(/Runs Groomed\s+\d+\s+([A-Z][\s\S]{30,280}?\.)/);
    if (mNote) data.notes = mNote[1].trim();
  }

  if (liftRes.status === 'fulfilled') {
    const html = liftRes.value;
    const lifts: ParsedLift[] = [];
    const blocks = html.split(/<div class="row panel">/i).slice(1);
    for (const blk of blocks) {
      const chunk = blk.slice(0, 700);
      const nameM = chunk.match(/<strong[^>]*>([\s\S]*?)<\/strong>/i);
      if (!nameM) continue;
      const lName = stripTags(nameM[1]);
      if (!lName) continue;
      const isOpen = /class="[^"]*\bopen_icon\b/i.test(chunk) || /<i>\s*Open\s*<\/i>/i.test(chunk);
      const hoursM = chunk.match(/<\/strong>\s*-\s*([^<]+)/i);
      const hours = hoursM ? decodeEntities(hoursM[1]).trim().slice(0, 42) : '8:45am - 3:30pm';
      let liftType = 'chair_lift';
      if (/gondola/i.test(lName)) liftType = 'gondola';
      else if (/carpet|sidewalk|passage|magic/i.test(lName)) liftType = 'magic_carpet';
      else if (/t-bar/i.test(lName)) liftType = 't-bar';

      lifts.push({
        name: lName,
        normName: normName(lName),
        status: isOpen ? 'open' : 'closed',
        hours,
        liftType,
        zone: 'Big White',
      });
    }
    if (lifts.length > 0) {
      data.lifts = lifts;
      data.liftsTotal = lifts.length;
      const openCnt = lifts.filter((l) => l.status === 'open').length;
      if (openCnt > data.liftsOpen) data.liftsOpen = openCnt;
    }
  }

  if (groomRes.status === 'fulfilled') {
    const html = groomRes.value;
    const trails: ParsedTrail[] = [];
    const seen = new Set<string>();
    let currentZone = 'Big White';

    const tokenRe =
      /<div class="panel">\s*<strong[^>]*>([\s\S]*?)<\/strong>|<div class="row run-line">([\s\S]*?)<\/div>\s*<\/div>\s*(?=<div class="row run-line">|<\/div>)/gi;
    let gm: RegExpExecArray | null;
    while ((gm = tokenRe.exec(html)) !== null) {
      if (gm[1] !== undefined) {
        currentZone = stripTags(gm[1]);
        continue;
      }
      const chunk = gm[2] || '';
      const rnM = chunk.match(/run-name">\s*([\s\S]*?)\s*(?:<div>|<\/div>)/i);
      if (!rnM) continue;
      const tName = stripTags(rnM[1]);
      if (!tName) continue;
      const nKey = normName(tName);
      if (seen.has(nKey)) continue;
      seen.add(nKey);

      let difficulty: Difficulty = 'blue';
      if (/green_run/i.test(chunk)) difficulty = 'green';
      else if (/blue_run/i.test(chunk)) difficulty = 'blue';
      else if (/double_black_run/i.test(chunk)) difficulty = 'double-black';
      else if (/black_run/i.test(chunk)) difficulty = 'black';

      const groomed = /groomed_icon/i.test(chunk);
      const isOpen = /open_icon/i.test(chunk) || groomed;

      trails.push({
        name: tName,
        normName: nKey,
        difficulty,
        groomed,
        status: isOpen ? 'open' : 'closed',
        zone: currentZone,
      });
    }

    if (trails.length > 0) {
      data.trails = trails;
      data.runsTotal = Math.max(data.runsTotal, trails.length);
      const openRuns = trails.filter((t) => t.status === 'open').length;
      if (openRuns > data.runsOpen) data.runsOpen = openRuns;
      const gCnt = trails.filter((t) => t.status === 'open' && t.groomed).length;
      if (gCnt > data.groomedCount) data.groomedCount = gCnt;
    }
  }

  return data;
}
