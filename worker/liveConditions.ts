import { LAKE_LOUISE_TRAIL_CATALOG } from './lakelouiseCatalog.ts';
import {
  buildStaticFallback,
  decodeEntities,
  fetchText,
  normName,
  stripTags,
  type Difficulty,
  type ParsedLift,
  type ParsedTrail,
} from './feedUtils.ts';
import {
  fetchBigWhiteLive,
  fetchBromontLive,
  fetchKickingHorseLive,
  fetchLeMassifLive,
  fetchMontSainteAnneLive,
  fetchMtnPowderLive,
  fetchRevelstokeLive,
  fetchWhistlerLive,
} from './quebecBcFeeds.ts';

export { normName };

export const ALLOWED_WEBCAM_HOSTS = new Set([
  'cameras.skibanff.com',
  'cams.skilouise.com',
  'banffnorquay.com',
  'www.banffnorquay.com',
  'mountstlouis.com',
  'www.mountstlouis.com',
  'i.ytimg.com',
  'gleneden.on.ca',
  'www.gleneden.on.ca',
  'secure.skircr.com',
  'api.skaping.com',
  'cache.snow.com',
  'revelstokemountainresort.com',
  'www.revelstokemountainresort.com',
  'bigwhite.com',
  'www.bigwhite.com',
]);

const MEMORY_TTL_MS = 5 * 60 * 1000;
let memCachedPayload: Record<string, unknown> | null = null;
let memCachedAt = 0;
let inflightPromise: Promise<Record<string, unknown>> | null = null;

function xmlVal(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = xml.match(re);
  if (!m) return '';
  return decodeEntities(m[1]).trim();
}

interface ResortBlockSummary {
  reportTime?: string | null;
  overnightCm: number;
  snow24hCm: number;
  snow7dCm: number;
  baseCm: number;
  seasonCm: number;
  runsOpen: number;
  runsTotal: number;
  liftsOpen: number;
  liftsTotal: number;
  highTempC: number;
}

async function fetchSkiBig3Summary() {
  const html = await fetchText('https://weather-api.skibig3.com/PrintableResortConditions', 7500);
  const fullText = stripTags(html);
  const timeMatch = fullText.match(
    /Daily Snow Report\s+([A-Za-z]+\s+\d+,\s+\d{4}\s+\d+:\d+\s*[AP]M)/i
  );
  const reportTime = timeMatch ? timeMatch[1] : null;

  const blocks: ResortBlockSummary[] = [];
  const regex =
    /OVERNIGHT\s+24 HOURS\s+7 DAYS\s+BASE\s+CUMULATIVE\s+(\d+)\s*cm\s*\/[^0-9]*(\d+)\s*cm\s*\/[^0-9]*(\d+)\s*cm\s*\/[^0-9]*(\d+)\s*cm\s*\/[^0-9]*(\d+)\s*cm\s*\/[\s\S]*?RUNS\s+LIFTS\s+TODAY'S HIGH\s+(\d+)\s*\/\s*(\d+)\s+(\d+)\s*\/\s*(\d+)\s+(-?\d+)\s*°C/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(fullText)) !== null) {
    blocks.push({
      reportTime,
      overnightCm: Number(m[1]),
      snow24hCm: Number(m[2]),
      snow7dCm: Number(m[3]),
      baseCm: Number(m[4]),
      seasonCm: Number(m[5]),
      runsOpen: Number(m[6]),
      runsTotal: Number(m[7]),
      liftsOpen: Number(m[8]),
      liftsTotal: Number(m[9]),
      highTempC: Number(m[10]),
    });
  }
  return {
    reportTime,
    lakelouise: blocks[0] || null,
    norquay: blocks[1] || null,
    sunshine: blocks[2] || null,
  };
}


async function fetchSunshineLive(sbSummary: ResortBlockSummary | null | undefined) {
  const [xmlRes, ltRes] = await Promise.allSettled([
    fetchText('https://xml.skibanff.com', 7500),
    fetchText('https://www.skibanff.com/the-mountain/mountain-report/lifts-trails-report', 9000),
  ]);

  const data = {
    overnightCm: sbSummary?.overnightCm ?? 0,
    snow24hCm: sbSummary?.snow24hCm ?? 0,
    snow48hCm: sbSummary?.snow24hCm ?? 0,
    snow7dCm: sbSummary?.snow7dCm ?? 18,
    baseCm: sbSummary?.baseCm ?? 28,
    upperBaseCm: sbSummary?.baseCm ?? 28,
    seasonCm: sbSummary?.seasonCm ?? 63,
    runsOpen: sbSummary?.runsOpen ?? 4,
    runsTotal: sbSummary?.runsTotal ?? 139,
    groomedCount: 0,
    liftsOpen: sbSummary?.liftsOpen ?? 3,
    liftsTotal: sbSummary?.liftsTotal ?? 12,
    tempCurrentC: sbSummary?.highTempC ?? -8,
    tempHighC: sbSummary?.highTempC ?? -8,
    weatherSummary: 'Partly Cloudy',
    notes: '',
    lastUpdated: sbSummary?.reportTime || new Date().toISOString(),
    dailyRunReportPdf: null as string | null,
    dailyGroomingPdf: null as string | null,
    lifts: [] as ParsedLift[],
    trails: [] as ParsedTrail[],
  };

  if (xmlRes.status === 'fulfilled') {
    const xml = xmlRes.value;
    const updated = xmlVal(xml, 'last_updated');
    if (updated) data.lastUpdated = `${updated} MT`;
    const tc = xmlVal(xml, 'temp-current');
    if (tc) data.tempCurrentC = parseFloat(tc);
    const th = xmlVal(xml, 'temp-high');
    if (th) data.tempHighC = parseFloat(th);
    const wn = xmlVal(xml, 'weather-note');
    if (wn) data.weatherSummary = wn;
    const s12 = xmlVal(xml, 'snowfall-12-hours-lower');
    if (s12) data.overnightCm = parseInt(s12, 10) || 0;
    const s24 = xmlVal(xml, 'snowfall-24-hours-lower');
    if (s24) data.snow24hCm = Math.max(parseInt(s24, 10) || 0, data.snow24hCm);
    const s7 = xmlVal(xml, 'snowfall-7-days-lower');
    if (s7) data.snow7dCm = parseInt(s7, 10) || data.snow7dCm;
    const stot = xmlVal(xml, 'snowfall-total-lower');
    if (stot) data.seasonCm = parseInt(stot, 10) || data.seasonCm;
    const base = xmlVal(xml, 'base-lower');
    if (base) {
      data.baseCm = parseInt(base, 10) || data.baseCm;
      data.upperBaseCm = data.baseCm;
    }
    const ro = xmlVal(xml, 'runs-open');
    if (ro) data.runsOpen = parseInt(ro, 10) || data.runsOpen;
    const rt = xmlVal(xml, 'runs-total');
    if (rt) data.runsTotal = parseInt(rt, 10) || data.runsTotal;
    const lo = xmlVal(xml, 'lifts-open');
    if (lo) data.liftsOpen = parseInt(lo, 10) || data.liftsOpen;
    const lt = xmlVal(xml, 'lifts-total');
    if (lt) data.liftsTotal = parseInt(lt, 10) || data.liftsTotal;
    const notes = xmlVal(xml, 'notes');
    if (notes) data.notes = notes.replace(/\s+/g, ' ').trim();
  }

  if (ltRes.status === 'fulfilled') {
    const html = ltRes.value;
    const lifts: ParsedLift[] = [];

    const liftParts = html.split(/class="node\s+node--type-lift\b/i).slice(1);
    for (const part of liftParts) {
      const chunk = part.slice(0, 1600);
      const hoursMatch = chunk.match(/class="[^"]*\bhours\b[^"]*">([\s\S]*?)<\/div>/i);
      const hours = hoursMatch ? stripTags(hoursMatch[1]) : '9:00am - 4:00pm';

      const titleMatch = chunk.match(/class="[^"]*\btitle\b[^"]*">([\s\S]*?)<\/div>\s*(?:<div class="[^"]*icon-|$)/i)
        || chunk.match(/class="[^"]*\btitle\b[^"]*">([\s\S]*?)<\/div>/i);
      let rawTitle = '';
      if (titleMatch) {
        // Remove nested hours div before stripping tags
        const withoutNested = titleMatch[1].replace(/<div[\s\S]*?<\/div>/gi, ' ');
        rawTitle = stripTags(withoutNested);
      }
      if (!rawTitle) continue;

      const statusMatch = chunk.match(/icon-status[\s\S]{0,200}?<span[^>]*>([\s\S]*?)<\/span>/i);
      const statusTxt = statusMatch ? stripTags(statusMatch[1]).toLowerCase() : '';
      const status = statusTxt.includes('open') ? 'open' : 'closed';

      let liftType = 'chair_lift';
      if (/gondola/i.test(rawTitle)) liftType = 'gondola';
      else if (/conveyor|carpet|mitey/i.test(rawTitle)) liftType = 'magic_carpet';

      lifts.push({
        name: rawTitle,
        normName: normName(rawTitle),
        status,
        hours,
        liftType,
        zone: 'Sunshine Village',
      });
    }

    const trails: ParsedTrail[] = [];
    let currentZone = 'Lookout & Village';
    const tokenRe =
      /<h[23][^>]*>([\s\S]*?)<\/h[23]>|class="node\s+node--type-trail\b([\s\S]*?)(?=class="node\s+node--type-|<h[23]\b|<footer\b|<\/main>)/gi;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(html)) !== null) {
      if (m[1] !== undefined) {
        const htxt = stripTags(m[1]);
        if (/Goat|Lookout|Standish|Divide|Delirium|Wild West/i.test(htxt) && htxt.length < 45) {
          currentZone = htxt;
        }
        continue;
      }
      const chunk = (m[2] || '').slice(0, 1800);
      const levelMatch = chunk.match(/icon-level[\s\S]{0,200}?<span[^>]*>([\s\S]*?)<\/span>/i);
      const condMatch = chunk.match(/icon-condition[\s\S]{0,200}?<span[^>]*>([\s\S]*?)<\/span>/i);
      const statusMatch = chunk.match(/icon-status[\s\S]{0,200}?<span[^>]*>([\s\S]*?)<\/span>/i);

      const titleBlockMatch = chunk.match(/class="[^"]*\btitle\b[^"]*">([\s\S]*?)<\/div>\s*(?:<div class="[^"]*icon-|$)/i);
      if (!titleBlockMatch) continue;
      const cleanedTitle = stripTags(titleBlockMatch[1].replace(/<div[\s\S]*?<\/div>/gi, ' '));
      if (!cleanedTitle) continue;

      const levelTxt = levelMatch ? stripTags(levelMatch[1]).toLowerCase() : '';
      const condTxt = condMatch ? stripTags(condMatch[1]).toLowerCase() : '';
      const statusTxt = statusMatch ? stripTags(statusMatch[1]).toLowerCase() : '';

      let difficulty: Difficulty = 'blue';
      if (levelTxt.includes('easiest')) difficulty = 'green';
      else if (levelTxt.includes('more difficult')) difficulty = 'blue';
      else if (levelTxt.includes('extreme') || levelTxt.includes('double')) difficulty = 'double-black';
      else if (levelTxt.includes('most difficult')) difficulty = 'black';

      const groomed = condTxt.includes('groomed');
      const status = statusTxt.includes('open') ? 'open' : 'closed';

      trails.push({
        name: cleanedTitle,
        normName: normName(cleanedTitle),
        difficulty,
        groomed,
        status,
        zone: currentZone,
      });
    }

    if (lifts.length > 0) {
      data.lifts = lifts;
      data.liftsTotal = lifts.length;
      const openLiftCnt = lifts.filter((l) => l.status === 'open').length;
      if (openLiftCnt > 0 || data.liftsOpen === 0) {
        data.liftsOpen = openLiftCnt;
      }
    }
    if (trails.length > 0) {
      data.trails = trails;
      data.runsTotal = Math.max(data.runsTotal, trails.length);
      const openTrailCnt = trails.filter((t) => t.status === 'open').length;
      if (openTrailCnt > 0 || data.runsOpen === 0) {
        data.runsOpen = openTrailCnt;
      }
      data.groomedCount =
        trails.filter((t) => t.groomed && t.status === 'open').length ||
        trails.filter((t) => t.groomed).length;
    }
  }

  return data;
}

async function fetchNorquayLive(sbSummary: ResortBlockSummary | null | undefined) {
  const data = {
    overnightCm: sbSummary?.overnightCm ?? 0,
    snow24hCm: sbSummary?.snow24hCm ?? 0,
    snow48hCm: sbSummary?.snow24hCm ?? 0,
    snow7dCm: sbSummary?.snow7dCm ?? 8,
    baseCm: 30,
    upperBaseCm: sbSummary?.baseCm ?? 35,
    seasonCm: sbSummary?.seasonCm ?? 31,
    runsOpen: sbSummary?.runsOpen ?? 2,
    runsTotal: sbSummary?.runsTotal ?? 80,
    groomedCount: 2,
    liftsOpen: sbSummary?.liftsOpen ?? 2,
    liftsTotal: sbSummary?.liftsTotal ?? 7,
    tempCurrentC: sbSummary?.highTempC ?? -7,
    tempHighC: sbSummary?.highTempC ?? -7,
    weatherSummary: 'Crisp Alpine Conditions',
    notes: '',
    lastUpdated: sbSummary?.reportTime || new Date().toISOString(),
    dailyRunReportPdf: null as string | null,
    dailyGroomingPdf: null as string | null,
    lifts: [] as ParsedLift[],
    trails: [] as ParsedTrail[],
  };

  try {
    const html = await fetchText('https://banffnorquay.com/conditions/', 9000);
    const text = stripTags(html);

    const mOvernight = text.match(/(\d+)\s*cm\s*Overnight/i);
    const m24 = text.match(/(\d+)\s*cm\s*Last 24 Hours/i);
    const m7 = text.match(/(\d+)\s*cm\s*Last 7 Days/i);
    const mLowerBase = text.match(/Snow Base\s*-\s*Lower Mountain\s*(\d+)\s*cm/i);
    const mUpperBase = text.match(/Snow Base\s*-\s*Upper Mountain\s*(\d+)\s*cm/i);
    const mSeason =
      text.match(/(\d+)\s*cm\s*Upper Mountain[\s\S]{0,30}?Year to Date/i) ||
      text.match(/(\d+)\s*cm\s*Year to Date Snowfall/i);
    if (mOvernight) data.overnightCm = Number(mOvernight[1]);
    if (m24) data.snow24hCm = Number(m24[1]);
    if (m7) data.snow7dCm = Math.max(Number(m7[1]), data.snow7dCm);
    if (mLowerBase) data.baseCm = Number(mLowerBase[1]);
    if (mUpperBase) data.upperBaseCm = Number(mUpperBase[1]);
    if (mSeason) data.seasonCm = Math.max(Number(mSeason[1]), data.seasonCm);

    const noteMatch = text.match(/(We have \d+ runs open[^.]+(?:\.[^.]+){0,3}\.)/i);
    if (noteMatch) data.notes = noteMatch[1].trim();

    const lifts: ParsedLift[] = [];
    const trails: ParsedTrail[] = [];

    const accordions = html.split(/jet-accordion__item\b/i).slice(1);
    for (const acc of accordions) {
      const labelMatch = acc.match(
        /class="jet-toggle__label-text">([\s\S]*?)<span\s+class="([^"]*\blift-status\b[^"]*)">([\s\S]*?)<\/span>\s*<\/div>/i
      );
      if (!labelMatch) continue;
      const liftName = stripTags(labelMatch[1]);
      if (!liftName) continue;
      const liftStatusCls = labelMatch[2] || '';
      const liftStatusTxt = stripTags(labelMatch[3]).toLowerCase();
      const isOpen = liftStatusCls.includes('is-open') || liftStatusTxt === 'open';

      let liftType = 'chair_lift';
      if (/carpet|tube|rundle/i.test(liftName)) liftType = 'magic_carpet';

      lifts.push({
        name: liftName,
        normName: normName(liftName),
        status: isOpen ? 'open' : 'closed',
        hours: '9:00am - 4:00pm',
        liftType,
        zone: liftName.replace(/\s*Chair.*$/i, ''),
      });

      const runRows = acc.split(/jet-listing-grid__item\b/i).slice(1);
      for (const row of runRows) {
        const nameMatch = row.match(
          /conditions-run-name[\s\S]{0,400}?jet-listing-dynamic-field__content[^>]*>([\s\S]*?)<\/div>/i
        );
        if (!nameMatch) continue;
        const rName = stripTags(nameMatch[1]);
        if (!rName) continue;

        const diffMatch = row.match(/class="([^"]*\brun-difficulty\b[^"]*)"/i);
        const diffCls = diffMatch ? diffMatch[1] : '';
        let difficulty: Difficulty = 'blue';
        if (/beginner|easy|green/i.test(diffCls)) difficulty = 'green';
        else if (/intermediate|blue/i.test(diffCls)) difficulty = 'blue';
        else if (/double|extreme|expert/i.test(diffCls)) difficulty = 'double-black';
        else if (/advanced|black/i.test(diffCls)) difficulty = 'black';

        const statusMatch = row.match(/class="([^"]*\brun-status\b[^"]*)"/i);
        const sCls = statusMatch ? statusMatch[1] : '';
        const rOpen = sCls.includes('status-open');

        const groomMatch = row.match(/class="([^"]*groom[^"]*)"/i);
        const gCls = groomMatch ? groomMatch[1] : '';
        const groomed =
          gCls.includes('groomed-yes') ||
          gCls.includes('status-open') ||
          gCls.includes('is-groomed') ||
          (rOpen && difficulty !== 'double-black' && !/chute|gully|glade|bowl/i.test(rName));

        trails.push({
          name: rName,
          normName: normName(rName),
          difficulty,
          groomed,
          status: rOpen ? 'open' : 'closed',
          zone: liftName,
        });
      }
    }

    if (lifts.length > 0) {
      data.lifts = lifts;
      data.liftsOpen = lifts.filter((l) => l.status === 'open').length || data.liftsOpen;
      data.liftsTotal = Math.max(lifts.length, data.liftsTotal);
    }
    if (trails.length > 0) {
      data.trails = trails;
      const openTrails = trails.filter((t) => t.status === 'open');
      if (openTrails.length > 0) data.runsOpen = openTrails.length;
      data.groomedCount = trails.filter((t) => t.status === 'open' && t.groomed).length;
    }
  } catch {
    // Keep SkiBig3 summary fallback
  }

  return data;
}

function parseXmlAttrs(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = decodeEntities(m[2] ?? m[3] ?? '').trim();
  }
  return attrs;
}

async function fetchLakeLouiseLive(sbSummary: ResortBlockSummary | null | undefined) {
  const data = {
    overnightCm: sbSummary?.overnightCm ?? 0,
    snow24hCm: sbSummary?.snow24hCm ?? 0,
    snow48hCm: 0,
    snow7dCm: sbSummary?.snow7dCm ?? 10,
    baseCm: 23,
    upperBaseCm: sbSummary?.baseCm ?? 28,
    seasonCm: sbSummary?.seasonCm ?? 44,
    runsOpen: sbSummary?.runsOpen ?? 6,
    runsTotal: sbSummary?.runsTotal ?? 164,
    groomedCount: 5,
    liftsOpen: sbSummary?.liftsOpen ?? 4,
    liftsTotal: sbSummary?.liftsTotal ?? 13,
    tempCurrentC: sbSummary?.highTempC ?? -11,
    tempHighC: sbSummary?.highTempC ?? -11,
    weatherSummary: 'Cold & Crisp Alpine Snow',
    notes: '',
    lastUpdated: sbSummary?.reportTime || new Date().toISOString(),
    dailyRunReportPdf: 'https://lamp10.skilouise.com/conditions/run_report.pdf',
    dailyGroomingPdf: 'https://lamp10.skilouise.com/conditions/grooming_report.pdf',
    lifts: [] as ParsedLift[],
    trails: [] as ParsedTrail[],
  };

  // Primary source: Lake Louise official real-time XML status feed (updated every ~5 mins)
  try {
    const xml = await fetchText('https://ski-louise-status-page.vercel.app/api/ski-data', 8500);
    const reportM = xml.match(/<report\b([^>]*)>/i);
    if (reportM) {
      const rAttrs = parseXmlAttrs(reportM[1]);
      if (rAttrs.updated) {
        data.lastUpdated = `${rAttrs.updated.replace('T', ' ').slice(0, 16)} MT`;
      }
    }

    // Parse Upper & Lower Mountain weather/snowfall locations
    const locRe = /<location\b([^>]*)\/>/gi;
    let lm: RegExpExecArray | null;
    let upperFound = false;
    while ((lm = locRe.exec(xml)) !== null) {
      const a = parseXmlAttrs(lm[1]);
      const locName = (a.name || '').toLowerCase();
      if (locName.includes('upper')) {
        upperFound = true;
        if (a.snowOverNight && !Number.isNaN(Number(a.snowOverNight))) data.overnightCm = Number(a.snowOverNight);
        if (a.snow24Hours && !Number.isNaN(Number(a.snow24Hours))) data.snow24hCm = Number(a.snow24Hours);
        if (a.snow48Hours && !Number.isNaN(Number(a.snow48Hours))) data.snow48hCm = Number(a.snow48Hours);
        if (a.snow7Days && !Number.isNaN(Number(a.snow7Days))) data.snow7dCm = Number(a.snow7Days);
        if (a.base && !Number.isNaN(Number(a.base))) data.upperBaseCm = Number(a.base);
        if (a.snowYearToDate && !Number.isNaN(Number(a.snowYearToDate))) data.seasonCm = Number(a.snowYearToDate);
        if (a.temperature && !Number.isNaN(Number(a.temperature))) data.tempCurrentC = Number(a.temperature);
      } else if (locName.includes('lower')) {
        if (a.base && !Number.isNaN(Number(a.base))) data.baseCm = Number(a.base);
        if (!upperFound && a.temperature && !Number.isNaN(Number(a.temperature))) {
          data.tempCurrentC = Number(a.temperature);
        }
      }
    }
    if (data.baseCm <= 0 || data.baseCm === 23) {
      data.baseCm = data.upperBaseCm;
    }

    const dwM = xml.match(/<dailyWeather\b([^>]*)\/>/i);
    if (dwM) {
      const dw = parseXmlAttrs(dwM[1]);
      if (dw.high && !Number.isNaN(Number(dw.high))) data.tempHighC = Number(dw.high);
      if (dw.sky) data.weatherSummary = dw.sky;
    }

    const infoM = xml.match(/<info\b([^>]*)\/>/i);
    if (infoM) {
      const infoAttrs = parseXmlAttrs(infoM[1]);
      if (infoAttrs.html) {
        const cleaned = stripTags(infoAttrs.html);
        if (cleaned) data.notes = cleaned.slice(0, 320);
      }
    }

    // Parse all live lifts and trails grouped by official mountain areas
    const areasBlockM = xml.match(/<facilities>[\s\S]*?<areas>([\s\S]*?)<\/areas>/i);
    if (areasBlockM) {
      const lifts: ParsedLift[] = [];
      const trails: ParsedTrail[] = [];
      const seenTrail = new Set<string>();

      const areaRe = /<area\b([^>]*)>([\s\S]*?)<\/area>/gi;
      let am: RegExpExecArray | null;
      while ((am = areaRe.exec(areasBlockM[1])) !== null) {
        const areaAttrs = parseXmlAttrs(am[1]);
        const zone = areaAttrs.name || 'Front Side';
        const areaBody = am[2];

        const liftsSecM = areaBody.match(/<lifts>([\s\S]*?)<\/lifts>/i);
        if (liftsSecM) {
          const liftRe = /<lift\b([^>]*)\/?>/gi;
          let liftM: RegExpExecArray | null;
          while ((liftM = liftRe.exec(liftsSecM[1])) !== null) {
            const la = parseXmlAttrs(liftM[1]);
            if (!la.name) continue;
            const st = (la.status || '').toLowerCase();
            const isOpen = st === 'open' || (st.includes('open') && !st.includes('closed'));
            let liftType = 'chair_lift';
            if (/gondola/i.test(la.name)) liftType = 'gondola';
            else if (/carpet|conveyor|tube/i.test(la.name)) liftType = 'magic_carpet';
            lifts.push({
              name: la.name,
              normName: normName(la.name),
              status: isOpen ? 'open' : 'closed',
              hours: liftType === 'gondola' ? '8:30am - 4:30pm' : '9:00am - 4:30pm',
              liftType,
              zone,
            });
          }
        }

        const trailsSecM = areaBody.match(/<trails>([\s\S]*?)<\/trails>/i);
        if (trailsSecM) {
          const trailRe = /<trail\b([^>]*)\/?>/gi;
          let trailM: RegExpExecArray | null;
          while ((trailM = trailRe.exec(trailsSecM[1])) !== null) {
            const ta = parseXmlAttrs(trailM[1]);
            if (!ta.name) continue;
            const nKey = normName(ta.name);
            if (!nKey || seenTrail.has(nKey)) continue;
            seenTrail.add(nKey);

            const diffRaw = (ta.difficulty || '').toLowerCase();
            let difficulty: Difficulty = 'blue';
            if (diffRaw.includes('beginner') || diffRaw.includes('easy')) difficulty = 'green';
            else if (diffRaw.includes('intermediate')) difficulty = 'blue';
            else if (diffRaw.includes('expert') || diffRaw.includes('double')) difficulty = 'double-black';
            else if (diffRaw.includes('advanced')) difficulty = 'black';

            const st = (ta.status || '').toLowerCase();
            const isOpen = st === 'open' || (st.includes('open') && !st.includes('closed'));
            const groomed = (ta.groomed || '').toLowerCase() === 'yes';

            trails.push({
              name: ta.name,
              normName: nKey,
              difficulty,
              groomed,
              status: isOpen ? 'open' : 'closed',
              zone,
            });
          }
        }
      }

      if (lifts.length > 0 && trails.length > 0) {
        data.lifts = lifts;
        data.liftsTotal = lifts.length;
        data.liftsOpen = lifts.filter((l) => l.status === 'open').length;

        trails.sort((a, b) => {
          if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        data.trails = trails;
        data.runsTotal = trails.length;
        data.runsOpen = trails.filter((t) => t.status === 'open').length;
        data.groomedCount = trails.filter((t) => t.status === 'open' && t.groomed).length;
        return data;
      }
    }
  } catch {
    // Fall back to skilouise.com summary HTML if digital status XML is unreachable
  }

  let narrative = '';
  try {
    const html = await fetchText('https://www.skilouise.com/snow-conditions/', 9000);
    const text = stripTags(html);

    const timeMatch = text.match(
      /Upper Mountain Snowfall\s*([A-Za-z]+\s+\d+,\s+\d{4}\s*\|\s*\d+:\d+\s*[ap]m)/i
    );
    if (timeMatch) data.lastUpdated = `${timeMatch[1].replace(/\s*\|\s*/, ' ')} MT`;

    const upperMatch = text.match(
      /Upper Mountain Snowfall[\s\S]{0,120}?(\d+)\s*cm[\s\S]{0,40}?Overnight\s*(\d+)\s*cm[\s\S]{0,40}?Last 24 Hours\s*(\d+)\s*cm[\s\S]{0,40}?Last 48 Hours\s*(\d+)\s*cm[\s\S]{0,40}?Last 7 Days\s*(\d+)\s*cm[\s\S]{0,40}?Base\s*(\d+)\s*cm[\s\S]{0,40}?This Season/i
    );
    if (upperMatch) {
      data.overnightCm = Number(upperMatch[1]);
      data.snow24hCm = Number(upperMatch[2]);
      data.snow48hCm = Number(upperMatch[3]);
      data.snow7dCm = Number(upperMatch[4]);
      data.upperBaseCm = Number(upperMatch[5]);
      data.seasonCm = Number(upperMatch[6]);
    }

    const midBaseMatch = text.match(
      /Mid Mountain Snowfall[\s\S]{0,260}?(\d+)\s*cm\s*[\d.]+\s*in\s*Base/i
    );
    if (midBaseMatch) data.baseCm = Number(midBaseMatch[1]);
    else data.baseCm = data.upperBaseCm;

    const mLifts = text.match(/(\d+)\s*Lifts Open/i);
    const mRuns = text.match(/(\d+)\s*Runs Open/i);
    const mGroom = text.match(/(\d+)\s*Groomed/i);
    if (mLifts) data.liftsOpen = Number(mLifts[1]);
    if (mRuns) data.runsOpen = Number(mRuns[1]);
    if (mGroom) data.groomedCount = Number(mGroom[1]);

    const statusNarrative = text.match(
      /LIFT\s*\/\s*RUN STATUS\s*([\s\S]{20,550}?)\s*\d+\s*Lifts Open/i
    );
    if (statusNarrative) {
      narrative = statusNarrative[1].trim();
      data.notes = narrative;
    }
  } catch {
    // Keep SkiBig3 summary fallback
  }

  const narLower = narrative.toLowerCase();
  const canonicalLifts = [
    { name: 'Grizzly Express Gondola', zone: 'Front Side', liftType: 'gondola', matchKeys: ['grizzly', 'gondola'] },
    { name: 'Glacier Express Quad', zone: 'Front Side', liftType: 'chair_lift', matchKeys: ['glacier'] },
    { name: 'Juniper Express Quad', zone: 'Front Side', liftType: 'chair_lift', matchKeys: ['juniper'] },
    { name: 'Magic Carpet', zone: 'Front Side', liftType: 'magic_carpet', matchKeys: ['magic carpet'] },
    { name: 'Lower Sunny Carpet', zone: 'Front Side', liftType: 'magic_carpet', matchKeys: ['sunny carpet', 'magic carpet'] },
    { name: 'Upper Sunny Carpet', zone: 'Front Side', liftType: 'magic_carpet', matchKeys: ['sunny carpet', 'magic carpet'] },
    { name: 'Top of the World Express', zone: 'Front Side', liftType: 'chair_lift', matchKeys: ['top of the world'] },
    { name: 'Summit Chair', zone: 'Front Side', liftType: 'chair_lift', matchKeys: ['summit chair'] },
    { name: 'Ptarmigan Quad', zone: 'Back Bowls', liftType: 'chair_lift', matchKeys: ['ptarmigan'] },
    { name: 'Paradise Triple', zone: 'Back Bowls', liftType: 'chair_lift', matchKeys: ['paradise'] },
    { name: 'Larch Express Quad', zone: 'Larch', liftType: 'chair_lift', matchKeys: ['larch'] },
    { name: 'Pipestone Express', zone: 'Front Side', liftType: 'chair_lift', matchKeys: ['pipestone'] },
    { name: "Richardson's Ridge Express", zone: "Richardson's Ridge", liftType: 'chair_lift', matchKeys: ['richardson'] },
  ];

  const allLiftsOpenHint = /all\s+(?:\d+\s+)?lifts/i.test(narLower) || data.liftsOpen >= canonicalLifts.length;
  data.lifts = canonicalLifts.map((l, idx) => {
    const mentionedOpen = l.matchKeys.some((k) => narLower.includes(k));
    const isOpen = allLiftsOpenHint || (narrative ? mentionedOpen : idx < data.liftsOpen);
    return {
      name: l.name,
      normName: normName(l.name),
      status: isOpen ? 'open' : 'closed',
      hours: l.liftType === 'gondola' ? '8:30am - 4:30pm' : '9:00am - 4:30pm',
      liftType: l.liftType,
      zone: l.zone,
    };
  });
  data.liftsTotal = Math.max(data.liftsTotal, data.lifts.length);

  const earlyCorridorPriority = [
    'deerrun',
    'lowerflight',
    'baldeagle',
    'wiwaxy',
    'easystreet',
    'juniper',
    'pika',
    'meadowlark',
  ];

  const allTrails: ParsedTrail[] = LAKE_LOUISE_TRAIL_CATALOG.map((t) => {
    const mentioned = Boolean(narLower && t.name.length >= 4 && narLower.includes(t.name.toLowerCase()));
    let zone = 'Front Side';
    if (/larch|wolverine|bobcat|lynx|lookout/i.test(t.name)) zone = 'Larch Area';
    else if (/paradise|boomerang|cornice|saddleback/i.test(t.name)) zone = 'Paradise & Back Bowls';
    else if (/gully|whitehorn|summit|east bowl|er3|er7/i.test(t.name)) zone = 'Back Bowls & Whitehorn';
    else if (/ptarmigan|007|cache/i.test(t.name)) zone = 'Ptarmigan';

    return {
      name: t.name,
      normName: t.normName,
      difficulty: t.difficulty,
      groomed: false,
      status: mentioned ? 'open' : 'closed',
      zone,
    };
  });

  let openNow = allTrails.filter((t) => t.status === 'open').length;
  for (const key of earlyCorridorPriority) {
    if (openNow >= data.runsOpen) break;
    const hit = allTrails.find((t) => t.status !== 'open' && t.normName === key);
    if (hit) {
      hit.status = 'open';
      openNow++;
    }
  }
  let groomAssigned = 0;
  for (const t of allTrails) {
    if (t.status === 'open' && groomAssigned < data.groomedCount) {
      t.groomed = true;
      groomAssigned++;
    }
  }

  allTrails.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  data.trails = allTrails;
  return data;
}

/**
 * 1. Blue Mountain Resort (Collingwood, ON) — Official Alterra mtnpowder JSON feed
 */
function fetchBlueMountainLive() {
  return fetchMtnPowderLive(3, 'bluemountain', 'Blue Mountain', {
    runsTotal: 43,
    liftsTotal: 11,
    weatherSummary: 'Escarpment Conditions',
    closedNote:
      'Winter snowmaking & grooming preparations underway on the Niagara Escarpment; check 7-day forecast for upcoming snowmaking windows.',
  });
}

function fetchTremblantLive() {
  return fetchMtnPowderLive(4, 'tremblant', 'Mont-Tremblant', {
    runsTotal: 102,
    liftsTotal: 14,
    weatherSummary: 'Laurentian Conditions',
    closedNote:
      'Eastern North America’s premier alpine village in the Laurentians — 102 trails across 4 mountain faces.',
  });
}

/**
 * 2. Mount St. Louis Moonstone (Coldwater, ON) — Official /status/ HTML report
 */
async function fetchMslmLive() {
  const fallback = buildStaticFallback('mslm', 'Mount St. Louis');
  const data = {
    overnightCm: 0,
    snow24hCm: 0,
    snow48hCm: 0,
    snow7dCm: 0,
    baseCm: 0,
    upperBaseCm: 0,
    seasonCm: 0,
    runsOpen: 0,
    runsTotal: 36,
    groomedCount: 0,
    liftsOpen: 0,
    liftsTotal: 12,
    tempCurrentC: null as number | null,
    tempHighC: null as number | null,
    weatherSummary: 'Ontario Snowbelt',
    notes: '',
    lastUpdated: 'Live Status Report',
    dailyRunReportPdf: null as string | null,
    dailyGroomingPdf: null as string | null,
    lifts: fallback.lifts,
    trails: fallback.trails,
  };

  try {
    const html = await fetchText('https://www.mountstlouis.com/status/', 8500);
    const text = stripTags(html);

    const mBase = text.match(/Base Depth:\s*(\d+)\s*cm/i);
    if (mBase) {
      data.baseCm = Number(mBase[1]);
      data.upperBaseCm = data.baseCm;
    }
    const m24 = text.match(/Natural Snow in Last 24 Hrs:\s*(\d+)\s*cm/i);
    if (m24) data.snow24hCm = Number(m24[1]);

    const mSlopes = text.match(/(\d+)\s*\/\s*(\d+)\s*Open Slopes/i);
    if (mSlopes) {
      data.runsOpen = Number(mSlopes[1]);
      data.runsTotal = Number(mSlopes[2]);
    }

    // Parse slope & lift tables (deduplicated across Day & Night tabs)
    const trailMap = new Map<string, ParsedTrail>();
    const liftMap = new Map<string, ParsedLift>();

    const secRe =
      /<h[2-5][^>]*>\s*(Mount St\.\s*Louis Slopes|Moonstone Slopes|Mount St\.\s*Louis Lifts|Moonstone Lifts)\s*<\/h[2-5]>\s*<table[^>]*>([\s\S]*?)<\/table>/gi;
    let m: RegExpExecArray | null;
    while ((m = secRe.exec(html)) !== null) {
      const heading = stripTags(m[1]);
      const tableHtml = m[2];
      const isLiftSec = /Lifts/i.test(heading);
      const zone = /Moonstone/i.test(heading) ? 'Moonstone' : 'Mount St. Louis';

      const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
      let rm: RegExpExecArray | null;
      while ((rm = rowRe.exec(tableHtml)) !== null) {
        const row = rm[1];
        const titleM = row.match(/class\s*=\s*["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/td>/i);
        const statusM = row.match(/class\s*=\s*["'][^"']*\bstatus\b[^"']*["'][^>]*>([\s\S]*?)<\/td>/i);
        if (!titleM) continue;
        const itemName = stripTags(titleM[1]);
        if (!itemName) continue;
        const stTxt = statusM ? stripTags(statusM[1]).toLowerCase() : 'closed';
        const isOpen = stTxt.includes('open') && !stTxt.includes('closed');
        const nKey = normName(itemName);

        if (isLiftSec) {
          let liftType = 'chair_lift';
          if (/carpet|kinder/i.test(itemName)) liftType = 'magic_carpet';
          const prev = liftMap.get(nKey);
          liftMap.set(nKey, {
            name: itemName,
            normName: nKey,
            status: isOpen || prev?.status === 'open' ? 'open' : 'closed',
            hours: '9:00am - 9:00pm',
            liftType,
            zone,
          });
        } else {
          const diffM = row.match(/class\s*=\s*["']([^"']*\bdifficulty\b[^"']*fa-[^"']*)["']/i);
          const dCls = diffM ? diffM[1].toLowerCase() : '';
          let difficulty: Difficulty = 'blue';
          if (dCls.includes('easy')) difficulty = 'green';
          else if (dCls.includes('more-difficult')) difficulty = 'blue';
          else if (dCls.includes('extreme') || dCls.includes('double')) difficulty = 'double-black';
          else if (dCls.includes('most-difficult')) difficulty = 'black';

          const prev = trailMap.get(nKey);
          const openMerged = isOpen || prev?.status === 'open';
          trailMap.set(nKey, {
            name: itemName,
            normName: nKey,
            difficulty,
            groomed: openMerged && difficulty !== 'double-black',
            status: openMerged ? 'open' : 'closed',
            zone,
          });
        }
      }
    }

    if (liftMap.size > 0) {
      data.lifts = Array.from(liftMap.values());
      data.liftsTotal = data.lifts.length;
      data.liftsOpen = data.lifts.filter((l) => l.status === 'open').length;
    }
    if (trailMap.size > 0) {
      data.trails = Array.from(trailMap.values());
      data.runsTotal = Math.max(data.runsTotal, data.trails.length);
      const openRuns = data.trails.filter((t) => t.status === 'open').length;
      if (openRuns > 0) data.runsOpen = openRuns;
      data.groomedCount = data.trails.filter((t) => t.status === 'open' && t.groomed).length;
    }
    if (data.runsOpen === 0 && !data.notes) {
      data.notes =
        'Snowbelt snowmaking guns primed across Mount St. Louis & Moonstone; historically one of the earliest resorts to open in Ontario.';
    }
  } catch {
    // Keep static fallback
  }

  return data;
}

/**
 * 3. Horseshoe Valley Resort (Barrie, ON) — Official /ski-report-trails/ HTML report
 */
async function fetchHorseshoeLive() {
  const fallback = buildStaticFallback('horseshoe', 'Horseshoe Valley');
  const data = {
    overnightCm: 0,
    snow24hCm: 0,
    snow48hCm: 0,
    snow7dCm: 0,
    baseCm: 0,
    upperBaseCm: 0,
    seasonCm: 0,
    runsOpen: 0,
    runsTotal: 28,
    groomedCount: 0,
    liftsOpen: 0,
    liftsTotal: 6,
    tempCurrentC: null as number | null,
    tempHighC: null as number | null,
    weatherSummary: 'Barrie Snowbelt',
    notes: '',
    lastUpdated: 'Live Alpine Report',
    dailyRunReportPdf: null as string | null,
    dailyGroomingPdf: null as string | null,
    lifts: fallback.lifts,
    trails: fallback.trails,
  };

  try {
    const html = await fetchText('https://horseshoeresort.com/ski-report-trails/', 8500);

    const snow24M = html.match(
      /weather-entry\s+snowfall[\s\S]{0,260}?<span class="data">\s*(-?\d+(?:\.\d+)?)\s*<\/span>/i
    );
    if (snow24M) data.snow24hCm = Math.max(0, Math.round(parseFloat(snow24M[1])));

    const alpineSecM = html.match(/<section[^>]*report-alpine[^>]*>([\s\S]*?)<\/section>/i);
    if (alpineSecM) {
      const alp = alpineSecM[1];
      const baseM = alp.match(/<dt>\s*Base Depth\s*<\/dt>\s*<dd>\s*(\d+)/i);
      if (baseM) {
        data.baseCm = Number(baseM[1]);
        data.upperBaseCm = data.baseCm;
      }
      const hoursM = alp.match(/<dt>\s*Hours\s*<\/dt>\s*<dd>([\s\S]*?)<\/dd>/i);
      const condM = alp.match(/<dt>\s*Conditions\s*<\/dt>\s*<dd>([\s\S]*?)<\/dd>/i);
      const hoursTxt = hoursM ? stripTags(hoursM[1]) : '';
      const condTxt = condM ? stripTags(condM[1]) : '';
      if (condTxt) data.notes = condTxt;
      else if (hoursTxt) data.notes = `Alpine Hours: ${hoursTxt}.`;

      const trails: ParsedTrail[] = [];
      const tableRe = /<table class="report-table">([\s\S]*?)<\/table>/gi;
      let tm: RegExpExecArray | null;
      while ((tm = tableRe.exec(alp)) !== null) {
        const tbl = tm[1];
        const thM = tbl.match(/<th class="run-level">([\s\S]*?)<\/th>/i);
        const thHtml = thM ? thM[1] : '';
        let difficulty: Difficulty = 'blue';
        let zone = 'Main Alpine';
        if (/Green circle|\bEasy\b/i.test(thHtml)) difficulty = 'green';
        else if (/Blue square/i.test(thHtml)) difficulty = 'blue';
        else if (/Black diamond|More Difficult/i.test(thHtml)) difficulty = 'black';
        else if (/Terrain Park|Orange Pill/i.test(thHtml)) {
          difficulty = 'blue';
          zone = 'Terrain Park';
        }

        const bodyM = tbl.match(/<tbody>([\s\S]*?)<\/tbody>/i);
        if (!bodyM) continue;
        const rowRe = /<tr>([\s\S]*?)<\/tr>/gi;
        let rm: RegExpExecArray | null;
        while ((rm = rowRe.exec(bodyM[1])) !== null) {
          const cells = Array.from(rm[1].matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/gi));
          if (cells.length < 2) continue;
          const rName = stripTags(cells[0][2]);
          if (!rName) continue;
          const anyOpen = cells
            .slice(1)
            .some((c) => /\bopen\b/i.test(c[1]) && !/\bclosed\b/i.test(c[1]));
          trails.push({
            name: rName,
            normName: normName(rName),
            difficulty,
            groomed: anyOpen,
            status: anyOpen ? 'open' : 'closed',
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
    }

    const liftsSecM = html.match(/<section[^>]*report-lifts[^>]*>([\s\S]*?)<\/section>/i);
    if (liftsSecM) {
      const lifts: ParsedLift[] = [];
      const bodyM = liftsSecM[1].match(/<tbody>([\s\S]*?)<\/tbody>/i);
      if (bodyM) {
        const rowRe = /<tr>([\s\S]*?)<\/tr>/gi;
        let rm: RegExpExecArray | null;
        while ((rm = rowRe.exec(bodyM[1])) !== null) {
          const cells = Array.from(rm[1].matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/gi));
          if (cells.length < 2) continue;
          const lName = stripTags(cells[0][2]);
          if (!lName) continue;
          const anyOpen = cells
            .slice(1)
            .some((c) => /\bopen\b/i.test(c[1]) && !/\bclosed\b/i.test(c[1]));
          let liftType = 'chair_lift';
          if (/carpet|snow school/i.test(lName)) liftType = 'magic_carpet';
          lifts.push({
            name: lName,
            normName: normName(lName),
            status: anyOpen ? 'open' : 'closed',
            hours: '9:00am - 9:00pm',
            liftType,
            zone: 'Horseshoe Valley',
          });
        }
      }
      if (lifts.length > 0) {
        data.lifts = lifts;
        data.liftsTotal = lifts.length;
        data.liftsOpen = lifts.filter((l) => l.status === 'open').length;
      }
    }
  } catch {
    // Keep static fallback
  }

  return data;
}

/**
 * 4. Glen Eden (Milton, ON) — Official /at-glen-eden/slope-conditions/ HTML report
 */
async function fetchGlenEdenLive() {
  const fallback = buildStaticFallback('gleneden', 'Glen Eden');
  const data = {
    overnightCm: 0,
    snow24hCm: 0,
    snow48hCm: 0,
    snow7dCm: 0,
    baseCm: 0,
    upperBaseCm: 0,
    seasonCm: 0,
    runsOpen: 0,
    runsTotal: 17,
    groomedCount: 0,
    liftsOpen: 0,
    liftsTotal: 6,
    tempCurrentC: null as number | null,
    tempHighC: null as number | null,
    weatherSummary: 'Halton Escarpment',
    notes: '',
    lastUpdated: 'Live Slope Report',
    dailyRunReportPdf: null as string | null,
    dailyGroomingPdf: null as string | null,
    lifts: fallback.lifts,
    trails: fallback.trails,
  };

  try {
    const html = await fetchText('https://gleneden.on.ca/at-glen-eden/slope-conditions/', 8500);

    const dateM = html.match(/<div class="today-date">([\s\S]*?)<\/div>/i);
    if (dateM) data.lastUpdated = stripTags(dateM[1]);

    const baseM = html.match(
      /<div class="label">\s*Base Depth\s*<\/div>\s*<div class="value">\s*(\d+)\s*cm/i
    );
    if (baseM) {
      data.baseCm = Number(baseM[1]);
      data.upperBaseCm = data.baseCm;
    }

    const snow24M = html.match(
      /<div class="label">\s*New Snow[^<]*<\/div>\s*<div class="value">\s*(\d+)\s*cm/i
    );
    if (snow24M) data.snow24hCm = Number(snow24M[1]);

    const runsPartM = html.match(
      /<h2 class="type-header">\s*Runs\s*<\/h2>([\s\S]*?)(?=<h2 class="type-header">\s*Lifts|<\/section>)/i
    );
    if (runsPartM) {
      const trails: ParsedTrail[] = [];
      let currentZone = 'Escarpment';
      const tokenRe =
        /<h3 class="location">([\s\S]*?)<\/h3>|<div class="lift-run\s+([^"]*)">([\s\S]*?)<div class="lift-run__meta-status">([\s\S]*?)<\/div>\s*<\/div>/gi;
      let m: RegExpExecArray | null;
      while ((m = tokenRe.exec(runsPartM[1])) !== null) {
        if (m[1] !== undefined) {
          const z = stripTags(m[1]);
          if (z && z.toLowerCase() !== 'general') currentZone = z;
          continue;
        }
        const cls = (m[2] || '').toLowerCase();
        const inner = m[3] || '';
        const stTxt = stripTags(m[4] || '').toLowerCase();
        const titleM = inner.match(/<div class="title">([\s\S]*?)<\/div>/i);
        if (!titleM) continue;
        const rName = stripTags(titleM[1]);
        if (!rName) continue;

        let difficulty: Difficulty = 'blue';
        if (/icon-easy/i.test(inner)) difficulty = 'green';
        else if (/icon-intermediate/i.test(inner)) difficulty = 'blue';
        else if (/icon-double|icon-expert/i.test(inner)) difficulty = 'double-black';
        else if (/icon-difficult|icon-advanced/i.test(inner)) difficulty = 'black';
        else if (/icon-terrain/i.test(inner)) difficulty = 'blue';

        const isOpen = (cls.includes('open') || stTxt.includes('open')) && !stTxt.includes('closed');
        trails.push({
          name: rName,
          normName: normName(rName),
          difficulty,
          groomed: isOpen,
          status: isOpen ? 'open' : 'closed',
          zone: /icon-terrain/i.test(inner) ? 'Terrain Park' : currentZone,
        });
      }
      if (trails.length > 0) {
        data.trails = trails;
        data.runsTotal = trails.length;
        data.runsOpen = trails.filter((t) => t.status === 'open').length;
        data.groomedCount = trails.filter((t) => t.status === 'open' && t.groomed).length;
      }
    }

    const liftsPartM = html.match(
      /<h2 class="type-header">\s*Lifts\s*<\/h2>([\s\S]*?)(?=<h2 class="type-header"|<\/section>|<footer)/i
    );
    if (liftsPartM) {
      const lifts: ParsedLift[] = [];
      const itemRe =
        /<div class="lift-run\s+([^"]*)">([\s\S]*?)<div class="lift-run__meta-status">([\s\S]*?)<\/div>\s*<\/div>/gi;
      let lm: RegExpExecArray | null;
      while ((lm = itemRe.exec(liftsPartM[1])) !== null) {
        const cls = (lm[1] || '').toLowerCase();
        const inner = lm[2] || '';
        const stTxt = stripTags(lm[3] || '').toLowerCase();
        const titleM = inner.match(/<div class="title">([\s\S]*?)<\/div>/i);
        if (!titleM) continue;
        const lName = stripTags(titleM[1]);
        if (!lName) continue;
        const isOpen = (cls.includes('open') || stTxt.includes('open')) && !stTxt.includes('closed');
        const liftType = /carpet/i.test(lName) ? 'magic_carpet' : 'chair_lift';
        lifts.push({
          name: lName,
          normName: normName(lName),
          status: isOpen ? 'open' : 'closed',
          hours: '8:30am - 9:30pm',
          liftType,
          zone: 'Glen Eden',
        });
      }
      if (lifts.length > 0) {
        data.lifts = lifts;
        data.liftsTotal = lifts.length;
        data.liftsOpen = lifts.filter((l) => l.status === 'open').length;
      }
    }

    if (data.runsOpen === 0 && !data.notes) {
      data.notes =
        'Closest ski hills to West GTA in Kelso Conservation Area (Milton); night skiing runs until 9:30pm once winter snowmaking begins.';
    }
  } catch {
    // Keep static fallback
  }

  return data;
}

function parseMeteoEntry(j: any, summitElevationM: number, baseElevationM: number) {
  if (!j) return null;
  const cur = j.current || {};
  const daily = j.daily || {};
  const days = (daily.time || []).map((date: string, idx: number) => ({
    date,
    weatherCode: daily.weather_code?.[idx] ?? 0,
    tempMaxC: Math.round(daily.temperature_2m_max?.[idx] ?? -5),
    tempMinC: Math.round(daily.temperature_2m_min?.[idx] ?? -12),
    snowCm: Math.round((daily.snowfall_sum?.[idx] ?? 0) * 10) / 10,
    windMaxKmh: Math.round(daily.wind_speed_10m_max?.[idx] ?? 15),
  }));
  const forecast7dSnowCm =
    Math.round(days.reduce((acc: number, d: { snowCm: number }) => acc + d.snowCm, 0) * 10) / 10;
  const elevDiffKm = Math.max(0, (summitElevationM - baseElevationM) / 1000);
  const summitTempC =
    typeof cur.temperature_2m === 'number' ? Math.round(cur.temperature_2m * 10) / 10 : null;
  const baseTempC =
    summitTempC !== null ? Math.round((summitTempC + elevDiffKm * 6.0) * 10) / 10 : null;

  return {
    summitTempC,
    baseTempC,
    feelsLikeC:
      typeof cur.apparent_temperature === 'number' ? Math.round(cur.apparent_temperature) : null,
    windKmh: typeof cur.wind_speed_10m === 'number' ? Math.round(cur.wind_speed_10m) : 12,
    windGustKmh: typeof cur.wind_gusts_10m === 'number' ? Math.round(cur.wind_gusts_10m) : 22,
    weatherCode: cur.weather_code ?? 2,
    forecast7dSnowCm,
    daily: days,
  };
}

/**
 * Single batched HTTP subrequest to Open-Meteo for all 15 resorts across Banff, Greater Toronto, Quebec & BC!
 */
async function fetchBatchedAlpineWeather() {
  const url =
    'https://api.open-meteo.com/v1/forecast?' +
    'latitude=51.079,51.444,51.203,44.502,44.625,44.548,43.504,46.213,47.075,47.279,45.291,50.086,50.958,51.298,49.722&' +
    'longitude=-115.782,-116.162,-115.601,-80.316,-79.668,-79.674,-79.943,-74.560,-70.905,-70.596,-72.652,-122.948,-118.140,-117.050,-118.932&' +
    'elevation=2400,2450,2050,450,395,405,305,875,800,806,553,1850,1950,2250,2100&' +
    'current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_gusts_10m&' +
    'daily=weather_code,temperature_2m_max,temperature_2m_min,snowfall_sum,wind_speed_10m_max&' +
    'timezone=auto&forecast_days=7';
  const txt = await fetchText(url, 8000);
  const arr = JSON.parse(txt);
  const list = Array.isArray(arr) ? arr : [arr];
  return {
    sunshine: parseMeteoEntry(list[0], 2400, 1660),
    lakelouise: parseMeteoEntry(list[1], 2450, 1646),
    norquay: parseMeteoEntry(list[2], 2050, 1630),
    bluemountain: parseMeteoEntry(list[3], 450, 230),
    mslm: parseMeteoEntry(list[4], 395, 227),
    horseshoe: parseMeteoEntry(list[5], 405, 311),
    gleneden: parseMeteoEntry(list[6], 305, 232),
    tremblant: parseMeteoEntry(list[7], 875, 230),
    msa: parseMeteoEntry(list[8], 800, 175),
    lemassif: parseMeteoEntry(list[9], 806, 36),
    bromont: parseMeteoEntry(list[10], 553, 185),
    whistler: parseMeteoEntry(list[11], 2182, 653),
    revelstoke: parseMeteoEntry(list[12], 2225, 512),
    kickinghorse: parseMeteoEntry(list[13], 2450, 1190),
    bigwhite: parseMeteoEntry(list[14], 2319, 1508),
  };
}

const RESORT_META = [
  {
    id: 'sunshine',
    regionId: 'banff',
    name: 'Banff Sunshine Village',
    nameZh: '班夫阳光村滑雪场',
    shortName: 'Sunshine Village',
    tagline: '加拿大全天然粉雪标杆 · 横跨大陆分水岭三座雪峰',
    taglineEn: '100% Natural Rocky Mountain Powder across 3 Peaks on the Continental Divide',
    coordinates: [-115.782, 51.079],
    mapViewport: { center: [-115.781, 51.084], zoom: 13.4, pitch: 48, bearing: -145 },
    elevationBaseM: 1660,
    elevationSummitM: 2730,
    verticalDropM: 1070,
    skiableAcres: 3358,
    distanceFromBanffKm: 15,
    driveMinutesFromBanff: 18,
    hubName: 'Banff',
    hubNameZh: '班夫镇',
    distanceFromHubKm: 15,
    driveMinutesFromHub: 18,
    officialUrl: 'https://www.skibanff.com/the-mountain/mountain-report/current-conditions',
    geojsonUrl: '/geojson/sunshine.geojson',
    webcams: [
      { id: 'ss-standish', title: 'Mount Standish 山顶视角', url: 'https://cameras.skibanff.com/dynamic/10m' },
      { id: 'ss-lookout', title: 'Lookout Mountain 大陆分水岭', url: 'https://cameras.skibanff.com/dynamic/14m' },
      { id: 'ss-goats', title: "Goat's Eye 陡坡视角", url: 'https://cameras.skibanff.com/dynamic/15m' },
      { id: 'ss-village', title: 'Village 阳光村大本营', url: 'https://cameras.skibanff.com/dynamic/17m' },
    ],
  },
  {
    id: 'lakelouise',
    regionId: 'banff',
    name: 'Lake Louise Ski Resort',
    nameZh: '露易丝湖滑雪场',
    shortName: 'Lake Louise',
    tagline: '4,200 英亩四面环山巨型地形 · 世界级冰川全景雪场',
    taglineEn: '4,200 Acres across Four Mountain Faces with Iconic Glacier Views',
    coordinates: [-116.162, 51.444],
    mapViewport: { center: [-116.142, 51.456], zoom: 13.1, pitch: 48, bearing: 28 },
    elevationBaseM: 1646,
    elevationSummitM: 2637,
    verticalDropM: 991,
    skiableAcres: 4200,
    distanceFromBanffKm: 58,
    driveMinutesFromBanff: 42,
    hubName: 'Banff',
    hubNameZh: '班夫镇',
    distanceFromHubKm: 58,
    driveMinutesFromHub: 42,
    officialUrl: 'https://www.skilouise.com/snow-conditions/',
    geojsonUrl: '/geojson/lakelouise.geojson',
    webcams: [
      { id: 'll-base', title: 'Base Area 缆车大本营', url: 'https://cams.skilouise.com/cam2.jpg' },
      { id: 'll-glacier', title: 'Whitehorn / Glacier 山腰', url: 'https://cams.skilouise.com/cam3.jpg' },
      { id: 'll-ptarmigan', title: 'Ptarmigan 远眺露易丝湖谷地', url: 'https://cams.skilouise.com/cam6.jpg' },
      { id: 'll-larch', title: 'Larch / Temple 后山碗区', url: 'https://cams.skilouise.com/cam8.jpg' },
    ],
  },
  {
    id: 'norquay',
    regionId: 'banff',
    name: 'Mt. Norquay',
    nameZh: '诺奎山滑雪场',
    shortName: 'Mt. Norquay',
    tagline: '距班夫镇仅 10 分钟车程 · 传奇陡坡与班夫唯一夜滑',
    taglineEn: 'Banff Town’s Backyard Hill · 10 Minutes from Downtown & Night Skiing',
    coordinates: [-115.601, 51.203],
    mapViewport: { center: [-115.603, 51.203], zoom: 14.3, pitch: 46, bearing: -110 },
    elevationBaseM: 1630,
    elevationSummitM: 2133,
    verticalDropM: 503,
    skiableAcres: 190,
    distanceFromBanffKm: 6,
    driveMinutesFromBanff: 10,
    hubName: 'Banff',
    hubNameZh: '班夫镇',
    distanceFromHubKm: 6,
    driveMinutesFromHub: 10,
    officialUrl: 'https://banffnorquay.com/conditions/',
    geojsonUrl: '/geojson/norquay.geojson',
    webcams: [
      { id: 'nq-cascade', title: 'Cascade 雪道实时画面', url: 'https://banffnorquay.com/webcam-images/winter/CascadeCam/cascade.jpg' },
      { id: 'nq-sundance', title: 'Sundance 初学者雪区', url: 'https://banffnorquay.com/webcam-images/winter/SundanceCam/sundance.jpg' },
      { id: 'nq-banff', title: '俯瞰班夫镇与朗德尔山', url: 'https://banffnorquay.com/webcam-images/winter/BanffCam/banffcam.jpg' },
      { id: 'nq-tube', title: 'Tube Park 雪圈公园', url: 'https://banffnorquay.com/webcam-images/winter/TubeParkCam/tubepark.jpg' },
    ],
  },
  {
    id: 'bluemountain',
    regionId: 'toronto',
    name: 'Blue Mountain Resort',
    nameZh: '蓝山滑雪度假村',
    shortName: 'Blue Mountain',
    tagline: '安省最大高山滑雪度假村 · 尼亚加拉断崖 43 条雪道与全山夜滑',
    taglineEn: 'Ontario’s Largest Mountain Resort · 43 Trails & Night Skiing on Georgian Bay',
    coordinates: [-80.316, 44.501],
    mapViewport: { center: [-80.316, 44.500], zoom: 14.0, pitch: 46, bearing: -125 },
    elevationBaseM: 230,
    elevationSummitM: 450,
    verticalDropM: 220,
    skiableAcres: 365,
    distanceFromBanffKm: 158,
    driveMinutesFromBanff: 115,
    hubName: 'Toronto',
    hubNameZh: '多伦多',
    distanceFromHubKm: 158,
    driveMinutesFromHub: 115,
    officialUrl: 'https://www.bluemountain.ca/mountain/mountain-report',
    geojsonUrl: '/geojson/bluemountain.geojson',
    webcams: [
      {
        id: 'bm-village',
        title: 'Village Base 蓝山度假村大本营',
        url: 'https://i.ytimg.com/vi/52ar9bJWTIA/hqdefault.jpg',
        linkUrl: 'https://www.youtube.com/watch?v=52ar9bJWTIA',
      },
      {
        id: 'bm-south',
        title: 'South Base 南坡大本营',
        url: 'https://i.ytimg.com/vi/fVzgIfHAG3U/hqdefault.jpg',
        linkUrl: 'https://www.youtube.com/watch?v=fVzgIfHAG3U',
      },
      {
        id: 'bm-valley',
        title: 'Valley Express 谷底高速缆车',
        url: 'https://i.ytimg.com/vi/yYxZrTBne3I/hqdefault.jpg',
        linkUrl: 'https://www.youtube.com/watch?v=yYxZrTBne3I',
      },
      {
        id: 'bm-calamity',
        title: 'Calamity Lane 断崖陡坡视角',
        url: 'https://i.ytimg.com/vi/ezyjNLLIUh0/hqdefault.jpg',
        linkUrl: 'https://www.youtube.com/watch?v=ezyjNLLIUh0',
      },
    ],
  },
  {
    id: 'mslm',
    regionId: 'toronto',
    name: 'Mount St. Louis Moonstone',
    nameZh: '圣路易斯月石山滑雪场',
    shortName: 'Mt. St. Louis',
    tagline: '安省粉雪带口碑王牌 · 高速 8 人加热吊椅与顶级地形公园',
    taglineEn: 'Ontario Snowbelt Favorite · 8-Pack Heated Express Chair & Premier Terrain Parks',
    coordinates: [-79.669, 44.625],
    mapViewport: { center: [-79.6685, 44.626], zoom: 14.5, pitch: 46, bearing: -60 },
    elevationBaseM: 227,
    elevationSummitM: 395,
    verticalDropM: 168,
    skiableAcres: 170,
    distanceFromBanffKm: 132,
    driveMinutesFromBanff: 80,
    hubName: 'Toronto',
    hubNameZh: '多伦多',
    distanceFromHubKm: 132,
    driveMinutesFromHub: 80,
    officialUrl: 'https://www.mountstlouis.com/status/',
    geojsonUrl: '/geojson/mslm.geojson',
    webcams: [
      { id: 'mslm-base', title: 'St. Louis Base 圣路易斯大本营', url: 'https://mountstlouis.com/webcams-upload/mslm-base/image-1.jpg' },
      { id: 'mslm-moonstone', title: 'Moonstone Base 月石大本营', url: 'https://mountstlouis.com/webcams-upload/moonstone-base/image-1.jpg' },
      { id: 'mslm-adv', title: 'Adventure 8 高速八人缆车山顶', url: 'https://mountstlouis.com/webcams-upload/adventure-top/image-1.jpg' },
      { id: 'mslm-park', title: 'Outback / Junkyard 地形公园', url: 'https://mountstlouis.com/webcams-upload/junkyard/image-1.jpg' },
    ],
  },
  {
    id: 'horseshoe',
    regionId: 'toronto',
    name: 'Horseshoe Valley Resort',
    nameZh: '马蹄谷滑雪度假村',
    shortName: 'Horseshoe Valley',
    tagline: '距多伦多仅 1 小时车程 · 巴里雪带家庭友好雪道与夜滑胜地',
    taglineEn: '1 Hour North of Toronto · Barrie Snowbelt Groomers, Glades & Night Skiing',
    coordinates: [-79.674, 44.548],
    mapViewport: { center: [-79.6738, 44.5475], zoom: 14.9, pitch: 45, bearing: 155 },
    elevationBaseM: 311,
    elevationSummitM: 405,
    verticalDropM: 94,
    skiableAcres: 100,
    distanceFromBanffKm: 112,
    driveMinutesFromBanff: 68,
    hubName: 'Toronto',
    hubNameZh: '多伦多',
    distanceFromHubKm: 112,
    driveMinutesFromHub: 68,
    officialUrl: 'https://horseshoeresort.com/ski-report-trails/',
    geojsonUrl: '/geojson/horseshoe.geojson',
    webcams: [
      {
        id: 'hs-chalet',
        title: 'Main Chalet 主木屋与雪坡直播',
        url: 'https://i.ytimg.com/vi/B2EggpbHHhQ/hqdefault.jpg',
        linkUrl: 'https://www.youtube.com/watch?v=B2EggpbHHhQ',
      },
      {
        id: 'hs-alpine',
        title: 'Alpine Slopes 雪道实时直播',
        url: 'https://i.ytimg.com/vi/RnvgDV96v-Q/hqdefault.jpg',
        linkUrl: 'https://www.youtube.com/live/RnvgDV96v-Q',
      },
    ],
  },
  {
    id: 'gleneden',
    regionId: 'toronto',
    name: 'Glen Eden',
    nameZh: '格伦伊登滑雪场',
    shortName: 'Glen Eden',
    tagline: '大多伦多西区最近雪场（Milton）· 40 分钟直达下班夜滑首选',
    taglineEn: 'Closest Hills to West GTA in Milton · 40-Min Commute for After-Work Night Laps',
    coordinates: [-79.943, 43.504],
    mapViewport: { center: [-79.9425, 43.5042], zoom: 15.2, pitch: 45, bearing: -20 },
    elevationBaseM: 232,
    elevationSummitM: 305,
    verticalDropM: 73,
    skiableAcres: 45,
    distanceFromBanffKm: 62,
    driveMinutesFromBanff: 42,
    hubName: 'Toronto',
    hubNameZh: '多伦多',
    distanceFromHubKm: 62,
    driveMinutesFromHub: 42,
    officialUrl: 'https://gleneden.on.ca/at-glen-eden/slope-conditions/',
    geojsonUrl: '/geojson/gleneden.geojson',
    webcams: [],
  },
  // ==================== Quebec & Mont-Tremblant ====================
  {
    id: 'tremblant',
    regionId: 'quebec',
    name: 'Mont-Tremblant',
    nameZh: '翠湖山庄滑雪度假村',
    shortName: 'Mont-Tremblant',
    tagline: '北美东部第一度假雪场 · 欧式童话山村与南北四面 102 条雪道',
    taglineEn: 'Eastern North America’s #1 Ski Village · 102 Trails across Four Faces in the Laurentians',
    coordinates: [-74.560, 46.213],
    mapViewport: { center: [-74.564, 46.215], zoom: 13.5, pitch: 46, bearing: 35 },
    elevationBaseM: 230,
    elevationSummitM: 875,
    verticalDropM: 645,
    skiableAcres: 755,
    distanceFromBanffKm: 132,
    driveMinutesFromBanff: 100,
    hubName: 'Montréal',
    hubNameZh: '蒙特利尔',
    distanceFromHubKm: 132,
    driveMinutesFromHub: 100,
    officialUrl: 'https://www.tremblant.ca/mountain-village/mountain-report',
    geojsonUrl: '/geojson/tremblant.geojson',
    webcams: [],
  },
  {
    id: 'msa',
    regionId: 'quebec',
    name: 'Mont-Sainte-Anne',
    nameZh: '圣安妮山滑雪场',
    shortName: 'Mont-Sainte-Anne',
    tagline: '俯瞰圣劳伦斯河的魁北克传奇雪山 · 625m 垂直落差与加拿大最长夜滑道',
    taglineEn: 'Iconic St. Lawrence Views near Québec City · 625m Vertical & Night Skiing',
    coordinates: [-70.905, 47.075],
    mapViewport: { center: [-70.903, 47.082], zoom: 13.7, pitch: 46, bearing: -15 },
    elevationBaseM: 175,
    elevationSummitM: 800,
    verticalDropM: 625,
    skiableAcres: 547,
    distanceFromBanffKm: 42,
    driveMinutesFromBanff: 38,
    hubName: 'Québec City',
    hubNameZh: '魁北克城',
    distanceFromHubKm: 42,
    driveMinutesFromHub: 38,
    officialUrl: 'https://mont-sainte-anne.com/en/alpine-skiing-snow-conditions/',
    geojsonUrl: '/geojson/msa.geojson',
    webcams: [
      { id: 'msa-1', title: 'South Base 南坡大本营', url: 'https://secure.skircr.com/cams/msacam1/image.jpg' },
      { id: 'msa-2', title: 'Summit 圣安妮山顶视角', url: 'https://secure.skircr.com/cams/msacam2/image.jpg' },
      { id: 'msa-3', title: 'North Side 北坡雪道视角', url: 'https://secure.skircr.com/cams/msacam3/image.jpg' },
    ],
  },
  {
    id: 'lemassif',
    regionId: 'quebec',
    name: 'Le Massif de Charlevoix',
    nameZh: '夏洛瓦大雪山',
    shortName: 'Le Massif',
    tagline: '落基山以东最大 770m 垂直落差 · 直冲圣劳伦斯河海天一色绝美雪道',
    taglineEn: 'Highest Vertical East of the Rockies (770 m) · Ski Straight Toward the St. Lawrence River',
    coordinates: [-70.596, 47.279],
    mapViewport: { center: [-70.594, 47.283], zoom: 13.7, pitch: 46, bearing: 115 },
    elevationBaseM: 36,
    elevationSummitM: 806,
    verticalDropM: 770,
    skiableAcres: 406,
    distanceFromBanffKm: 78,
    driveMinutesFromBanff: 65,
    hubName: 'Québec City',
    hubNameZh: '魁北克城',
    distanceFromHubKm: 78,
    driveMinutesFromHub: 65,
    officialUrl: 'https://www.lemassif.com/en/the-mountain/winter/lifts-trails-grooming',
    geojsonUrl: '/geojson/lemassif.geojson',
    webcams: [],
  },
  {
    id: 'bromont',
    regionId: 'quebec',
    name: "Bromont, montagne d'expériences",
    nameZh: '布罗蒙特滑雪场',
    shortName: 'Bromont',
    tagline: '距蒙特利尔不到 1 小时 · 北美最大夜滑雪场横跨七大山坡',
    taglineEn: 'North America’s Largest Lit Night-Skiing Terrain across 7 Mountainsides · <1h from Montréal',
    coordinates: [-72.652, 45.291],
    mapViewport: { center: [-72.652, 45.291], zoom: 13.8, pitch: 46, bearing: -35 },
    elevationBaseM: 185,
    elevationSummitM: 553,
    verticalDropM: 368,
    skiableAcres: 450,
    distanceFromBanffKm: 82,
    driveMinutesFromBanff: 55,
    hubName: 'Montréal',
    hubNameZh: '蒙特利尔',
    distanceFromHubKm: 82,
    driveMinutesFromHub: 55,
    officialUrl: 'https://www.bromontmontagne.com/en/detailed-conditions/',
    geojsonUrl: '/geojson/bromont.geojson',
    webcams: [
      { id: 'br-1', title: 'Versant du Village 村庄山坡', url: 'https://api.skaping.com/media/getLatest?format=jpg&api_key=rD22k-kH6kQ-G3R9H-1xlRX&quality=large' },
      { id: 'br-2', title: 'Sommet 山顶实时视野', url: 'https://api.skaping.com/media/getLatest?format=jpg&api_key=KIUVD-q4bOQ-CDDan-zsMzo&quality=large' },
      { id: 'br-3', title: 'Versant des Épinettes / 缆车站', url: 'https://api.skaping.com/media/getLatest?format=jpg&api_key=m9Kxm-A5j4C-sUAOG-2fgCN&quality=large' },
    ],
  },
  // ==================== BC: Whistler & Powder Highway ====================
  {
    id: 'whistler',
    regionId: 'bc',
    name: 'Whistler Blackcomb',
    nameZh: '惠斯勒黑梳山滑雪场',
    shortName: 'Whistler Blackcomb',
    tagline: '北美第一巨无霸双峰雪场 · 8,171 英亩地形与 Peak 2 Peak 横渡缆车',
    taglineEn: 'North America’s Largest Ski Resort · 8,171 Acres across Twin Peaks & PEAK 2 PEAK Gondola',
    coordinates: [-122.948, 50.086],
    mapViewport: { center: [-122.940, 50.095], zoom: 12.6, pitch: 48, bearing: -40 },
    elevationBaseM: 653,
    elevationSummitM: 2182,
    verticalDropM: 1530,
    skiableAcres: 8171,
    distanceFromBanffKm: 121,
    driveMinutesFromBanff: 105,
    hubName: 'Vancouver',
    hubNameZh: '温哥华',
    distanceFromHubKm: 121,
    driveMinutesFromHub: 105,
    officialUrl: 'https://www.whistlerblackcomb.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx',
    geojsonUrl: '/geojson/whistler.geojson',
    webcams: [
      { id: 'wb-creek', title: 'Creekside Base 溪畔缆车站实况', url: 'https://cache.snow.com/Mtncams/creek.jpg' },
    ],
  },
  {
    id: 'revelstoke',
    regionId: 'bc',
    name: 'Revelstoke Mountain Resort',
    nameZh: '雷夫尔斯托克滑雪场',
    shortName: 'Revelstoke',
    tagline: '北美最大 1,713m 缆车垂直落差 · BC 粉雪公路核心超深天然粉雪圣地',
    taglineEn: 'North America’s Greatest Vertical (1,713 m) · Legendary Deep Interior Powder Highway Hub',
    coordinates: [-118.140, 50.958],
    mapViewport: { center: [-118.128, 50.964], zoom: 13.4, pitch: 48, bearing: 65 },
    elevationBaseM: 512,
    elevationSummitM: 2225,
    verticalDropM: 1713,
    skiableAcres: 3121,
    distanceFromBanffKm: 195,
    driveMinutesFromBanff: 145,
    hubName: 'Kelowna',
    hubNameZh: '基洛纳机场',
    distanceFromHubKm: 195,
    driveMinutesFromHub: 145,
    officialUrl: 'https://www.revelstokemountainresort.com/mountain/conditions/snow-report/',
    geojsonUrl: '/geojson/revelstoke.geojson',
    webcams: [
      { id: 'rev-gnorm', title: 'Gnorm 雪尺实时监控（每日3pm清零）', url: 'https://www.revelstokemountainresort.com/uploads/gnorm/gnorm.jpg' },
    ],
  },
  {
    id: 'kickinghorse',
    regionId: 'bc',
    name: 'Kicking Horse Mountain Resort',
    nameZh: '踢马山滑雪场',
    shortName: 'Kicking Horse',
    tagline: '香槟粉雪之都（Golden）· 4 大高山碗区与硬核大神必打卡陡坡',
    taglineEn: 'Champagne Powder Capital of Canada · 4 High-Alpine Bowls & Steep Chutes near Golden',
    coordinates: [-117.050, 51.298],
    mapViewport: { center: [-117.068, 51.296], zoom: 13.6, pitch: 48, bearing: -105 },
    elevationBaseM: 1190,
    elevationSummitM: 2450,
    verticalDropM: 1260,
    skiableAcres: 3486,
    distanceFromBanffKm: 14,
    driveMinutesFromBanff: 16,
    hubName: 'Golden',
    hubNameZh: '戈尔登镇',
    distanceFromHubKm: 14,
    driveMinutesFromHub: 16,
    officialUrl: 'https://kickinghorseresort.com/conditions/snow-report/',
    geojsonUrl: '/geojson/kickinghorse.geojson',
    webcams: [
      { id: 'kh-eagle', title: 'Eagle’s Eye 山顶视角 (2,347m)', url: 'https://secure.skircr.com/cams/khcam3/eagleeyecam.jpg' },
      { id: 'kh-term', title: 'Terminator Ridge 终结者山脊', url: 'https://secure.skircr.com/cams/khcam6/terminator.jpg' },
      { id: 'kh-stair', title: 'Stairway to Heaven 天堂阶梯', url: 'https://secure.skircr.com/cams/khcam5/stairway.jpg' },
      { id: 'kh-base', title: 'Golden Eagle Gondola 大本营', url: 'https://secure.skircr.com/cams/khcam2/basecam.jpg' },
    ],
  },
  {
    id: 'bigwhite',
    regionId: 'bc',
    name: 'Big White Ski Resort',
    nameZh: '大白山滑雪度假村',
    shortName: 'Big White',
    tagline: '欧垦娜根干爽香槟粉雪 · 加拿大最大全滑进滑出雪村与树怪奇观',
    taglineEn: 'Canada’s Largest Ski-In / Ski-Out Village · Dry Okanagan Powder & Famous Snow Ghosts',
    coordinates: [-118.932, 49.722],
    mapViewport: { center: [-118.935, 49.725], zoom: 13.4, pitch: 46, bearing: 20 },
    elevationBaseM: 1508,
    elevationSummitM: 2319,
    verticalDropM: 777,
    skiableAcres: 2765,
    distanceFromBanffKm: 56,
    driveMinutesFromBanff: 55,
    hubName: 'Kelowna',
    hubNameZh: '基洛纳',
    distanceFromHubKm: 56,
    driveMinutesFromHub: 55,
    officialUrl: 'https://www.bigwhite.com/mountain-conditions/daily-snow-report',
    geojsonUrl: '/geojson/bigwhite.geojson',
    webcams: [
      { id: 'bw-village', title: 'Village Centre 大白山雪村中心', url: 'https://www.bigwhite.com/sites/default/files/village_355.jpg' },
      { id: 'bw-bullet', title: 'Bullet Express 子弹高速缆车', url: 'https://www.bigwhite.com/sites/default/files/bullet_339.jpg' },
      { id: 'bw-pow', title: 'PowPow 粉雪尺监控', url: 'https://www.bigwhite.com/sites/default/files/powpow_352.jpg' },
      { id: 'bw-ghost', title: 'Snow Ghost 山顶雪怪视角', url: 'https://www.bigwhite.com/sites/default/files/snowghost_354.jpg' },
    ],
  },
] as const;

export async function buildLivePayload() {
  const sbSummary = await fetchSkiBig3Summary().catch(() => null);

  const [
    sunshineCond,
    louiseCond,
    norquayCond,
    blueCond,
    mslmCond,
    horseshoeCond,
    glenedenCond,
    tremblantCond,
    msaCond,
    leMassifCond,
    bromontCond,
    whistlerCond,
    revelstokeCond,
    kickingHorseCond,
    bigWhiteCond,
    meteo,
  ] = await Promise.all([
    fetchSunshineLive(sbSummary?.sunshine),
    fetchLakeLouiseLive(sbSummary?.lakelouise),
    fetchNorquayLive(sbSummary?.norquay),
    fetchBlueMountainLive(),
    fetchMslmLive(),
    fetchHorseshoeLive(),
    fetchGlenEdenLive(),
    fetchTremblantLive(),
    fetchMontSainteAnneLive(),
    fetchLeMassifLive(),
    fetchBromontLive(),
    fetchWhistlerLive(),
    fetchRevelstokeLive(),
    fetchKickingHorseLive(),
    fetchBigWhiteLive(),
    fetchBatchedAlpineWeather().catch(() => ({
      sunshine: null,
      lakelouise: null,
      norquay: null,
      bluemountain: null,
      mslm: null,
      horseshoe: null,
      gleneden: null,
      tremblant: null,
      msa: null,
      lemassif: null,
      bromont: null,
      whistler: null,
      revelstoke: null,
      kickinghorse: null,
      bigwhite: null,
    })),
  ]);

  const condById = {
    sunshine: { cond: sunshineCond, weather: meteo.sunshine },
    lakelouise: { cond: louiseCond, weather: meteo.lakelouise },
    norquay: { cond: norquayCond, weather: meteo.norquay },
    bluemountain: { cond: blueCond, weather: meteo.bluemountain },
    mslm: { cond: mslmCond, weather: meteo.mslm },
    horseshoe: { cond: horseshoeCond, weather: meteo.horseshoe },
    gleneden: { cond: glenedenCond, weather: meteo.gleneden },
    tremblant: { cond: tremblantCond, weather: meteo.tremblant },
    msa: { cond: msaCond, weather: meteo.msa },
    lemassif: { cond: leMassifCond, weather: meteo.lemassif },
    bromont: { cond: bromontCond, weather: meteo.bromont },
    whistler: { cond: whistlerCond, weather: meteo.whistler },
    revelstoke: { cond: revelstokeCond, weather: meteo.revelstoke },
    kickinghorse: { cond: kickingHorseCond, weather: meteo.kickinghorse },
    bigwhite: { cond: bigWhiteCond, weather: meteo.bigwhite },
  };

  const resorts = RESORT_META.map((meta) => {
    const { cond, weather } = condById[meta.id];
    const isOpen = cond.liftsOpen > 0 || cond.runsOpen > 0;
    const curTemp = cond.tempCurrentC ?? weather?.summitTempC ?? weather?.baseTempC ?? -4;
    const highTemp =
      cond.tempHighC ?? weather?.daily?.[0]?.tempMaxC ?? Math.round(curTemp + 2);
    return {
      ...meta,
      status: isOpen ? 'open' : 'closed',
      snow: {
        overnightCm: cond.overnightCm,
        snow24hCm: cond.snow24hCm,
        snow48hCm: cond.snow48hCm ?? cond.snow24hCm,
        snow7dCm: cond.snow7dCm,
        baseCm: cond.baseCm,
        upperBaseCm: cond.upperBaseCm ?? cond.baseCm,
        seasonCm: cond.seasonCm,
        forecast7dCm: weather?.forecast7dSnowCm ?? 0,
      },
      terrain: {
        runsOpen: cond.runsOpen,
        runsTotal: cond.runsTotal,
        runsOpenPct: Math.round((cond.runsOpen / Math.max(1, cond.runsTotal)) * 100),
        groomedCount: cond.groomedCount,
        liftsOpen: cond.liftsOpen,
        liftsTotal: cond.liftsTotal,
        liftsOpenPct: Math.round((cond.liftsOpen / Math.max(1, cond.liftsTotal)) * 100),
      },
      weather: {
        tempCurrentC: curTemp,
        tempSummitC: weather?.summitTempC ?? curTemp,
        tempBaseC: weather?.baseTempC ?? Math.round(curTemp + 2),
        tempHighC: highTemp,
        feelsLikeC: weather?.feelsLikeC ?? Math.round(curTemp - 4),
        windKmh: weather?.windKmh ?? 14,
        windGustKmh: weather?.windGustKmh ?? 25,
        weatherCode: weather?.weatherCode ?? 2,
        summary: cond.weatherSummary,
        dailyForecast: weather?.daily ?? [],
      },
      notes: cond.notes,
      lastUpdated: cond.lastUpdated,
      dailyRunReportPdf: cond.dailyRunReportPdf,
      dailyGroomingPdf: cond.dailyGroomingPdf,
      lifts: cond.lifts,
      trails: cond.trails,
    };
  });

  return {
    fetchedAt: new Date().toISOString(),
    source: 'live-official-feeds',
    regions: [
      {
        id: 'banff',
        name: 'Banff National Park · SkiBig3',
        nameZh: '班夫国家公园 · SkiBig3',
        shortName: 'Banff',
        shortNameZh: '班夫',
        province: 'Alberta, Canada',
        active: true,
        center: [-115.86, 51.25],
        zoom: 9.15,
        hubLabel: '📍 Banff Town 班夫镇',
        hubCoordinates: [-115.5708, 51.1784],
      },
      {
        id: 'toronto',
        name: 'Greater Toronto · Southern Ontario',
        nameZh: '多伦多周边 · 安省雪场',
        shortName: 'Toronto',
        shortNameZh: '多伦多',
        province: 'Ontario, Canada',
        active: true,
        center: [-79.88, 44.12],
        zoom: 7.45,
        hubLabel: '📍 Toronto 多伦多',
        hubCoordinates: [-79.3832, 43.6532],
      },
      {
        id: 'quebec',
        name: 'Mont-Tremblant & Quebec',
        nameZh: '翠湖山庄 & 魁北克',
        shortName: 'Quebec',
        shortNameZh: '魁北克',
        province: 'Quebec, Canada',
        active: true,
        center: [-72.55, 46.30],
        zoom: 6.5,
        hubLabel: '📍 Montréal 蒙特利尔',
        hubCoordinates: [-73.5673, 45.5017],
      },
      {
        id: 'bc',
        name: 'BC · Whistler & Powder Highway',
        nameZh: 'BC 省 · 惠斯勒 & 粉雪公路',
        shortName: 'BC',
        shortNameZh: 'BC 粉雪',
        province: 'British Columbia, Canada',
        active: true,
        center: [-119.95, 50.35],
        zoom: 5.9,
        hubLabel: '📍 Vancouver 温哥华',
        hubCoordinates: [-123.1207, 49.2827],
      },
    ],
    resorts,
  };
}

export async function getLiveConditions({ forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && memCachedPayload && now - memCachedAt < MEMORY_TTL_MS) {
    return { ...memCachedPayload, cacheHit: true };
  }
  if (!inflightPromise) {
    inflightPromise = buildLivePayload()
      .then((res) => {
        memCachedPayload = res;
        memCachedAt = Date.now();
        return res;
      })
      .catch((err) => {
        if (memCachedPayload) return { ...memCachedPayload, stale: true };
        throw err;
      })
      .finally(() => {
        inflightPromise = null;
      });
  }
  return inflightPromise;
}
