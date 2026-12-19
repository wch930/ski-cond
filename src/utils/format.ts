import type { Difficulty, LiftItem, ResortData, TrailItem, UnitSystem, Lang } from '../types';

export function normKey(str: string): string {
  if (!str) return '';
  const raw = str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&amp;/g, 'and')
    .replace(/&/g, 'and')
    .replace(/&#039;|['’`]/g, '');
  const stripped = raw
    .replace(
      /\b(\d+\s*person|quad|quadruple|sextuple|triple|chairlift|chair|express|xpress|high speed|six pack|luxury|fixed grip|conveyor|carpet|gondola|gondolas|telecabine|telecabines|telesiege|teleski|tapis|magique|platter|t-bar|lift|the|ii|i)\b/g,
      ' '
    )
    .replace(/[^a-z0-9]+/g, '');
  if (stripped.length >= 2) return stripped;
  return raw.replace(/\b(the|ii|i)\b/g, ' ').replace(/[^a-z0-9]+/g, '');
}

export function formatSnow(cm: number, unit: UnitSystem): string {
  if (unit === 'imperial') {
    const inches = cm / 2.54;
    const rounded = inches < 10 ? Math.round(inches * 10) / 10 : Math.round(inches);
    return `${rounded}"`;
  }
  return `${Math.round(cm * 10) / 10} cm`;
}

export function formatTemp(c: number, unit: UnitSystem): string {
  if (unit === 'imperial') {
    return `${Math.round((c * 9) / 5 + 32)}°F`;
  }
  return `${Math.round(c * 10) / 10}°C`;
}

export function formatElev(m: number, unit: UnitSystem): string {
  if (unit === 'imperial') {
    return `${Math.round(m * 3.28084).toLocaleString()} ft`;
  }
  return `${m.toLocaleString()} m`;
}

export function formatLength(m: number, unit: UnitSystem): string {
  if (!m) return '';
  if (unit === 'imperial') {
    const ft = Math.round(m * 3.28084);
    return ft >= 5280 ? `${(ft / 5280).toFixed(1)} mi` : `${ft.toLocaleString()} ft`;
  }
  return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${m} m`;
}

export function formatWind(kmh: number, unit: UnitSystem): string {
  if (unit === 'imperial') {
    return `${Math.round(kmh * 0.621371)} mph`;
  }
  return `${Math.round(kmh)} km/h`;
}

export function difficultyLabel(diff: Difficulty, lang: Lang): string {
  const zh: Record<Difficulty, string> = {
    green: '绿道 · 初级',
    blue: '蓝道 · 中级',
    black: '黑道 · 高级',
    'double-black': '双黑 · 专家',
  };
  const en: Record<Difficulty, string> = {
    green: 'Beginner',
    blue: 'Intermediate',
    black: 'Advanced',
    'double-black': 'Expert',
  };
  return lang === 'zh' ? zh[diff] : en[diff];
}

export function liftTypeLabel(liftType: string, lang: Lang): string {
  const t = (liftType || '').toLowerCase();
  if (t.includes('gondola') || t.includes('telecabine')) return lang === 'zh' ? '箱式缆车 Gondola' : 'Gondola';
  if (t.includes('carpet') || t.includes('conveyor') || t.includes('tapis')) return lang === 'zh' ? '魔毯 Magic Carpet' : 'Magic Carpet';
  if (t.includes('platter') || t.includes('t-bar') || t.includes('drag') || t.includes('rope') || t.includes('teleski')) return lang === 'zh' ? '拖牵 Surface Lift' : 'Surface Lift';
  return lang === 'zh' ? '吊椅缆车 Chairlift' : 'Chairlift';
}

export function weatherDescription(code: number, lang: Lang): string {
  if (code === 0) return lang === 'zh' ? '晴朗蓝天' : 'Bluebird Clear';
  if (code <= 2) return lang === 'zh' ? '晴间多云' : 'Partly Cloudy';
  if (code === 3) return lang === 'zh' ? '高山多云' : 'Overcast';
  if (code === 45 || code === 48) return lang === 'zh' ? '山间云雾' : 'Alpine Fog';
  if (code >= 51 && code <= 67) return lang === 'zh' ? '微雨湿雪' : 'Light Rain / Mix';
  if (code >= 71 && code <= 77) return lang === 'zh' ? '正在降雪' : 'Snowing';
  if (code === 85 || code === 86) return lang === 'zh' ? '阵雪粉雪' : 'Snow Showers';
  return lang === 'zh' ? '晴冷微风' : 'Crisp & Cool';
}

const TRAIL_ALIAS_MAP: Record<string, string> = {
  banffavenue: 'banffave',
  boutrysbowl: 'bountysbowl',
  strawberrypark: 'strawberryterrainpark',
  founder: 'founders',
  christmastree: 'christmastrees',
  trapperstrail: 'trappers',
  tpmainchutes: 'teepeemainchutes',
  parisbasin: 'paris',
  eagleflight: 'eaglesflight',
  '007ptarmigancattrack': 'ptarmigancattrack',
  twothirdsshoulder: '23shoulder',
  saddlebackbowl: 'saddleback',
  alpinehighway33: 'highway33',
  magiccastlegreen: 'castlegreen',
  magiccastleblue: 'castleblue',
  rossgold: 'rosssgold',
};

const LIFT_ALIAS_MAP: Record<string, string> = {
  stokebasetorevelationlodge: 'revelationupper',
  revelationlodgetovillagebase: 'revelationlower',
  jellybeen: 'jellybean',
  jellybeansurface: 'jellybean',
  megasnowcoastertuberide: 'tubepark',
  sunnysidemagic: 'lowersunny',
  sunnytube: 'uppersunny',
  kidsmagic: 'magic',
  secteurdebutant: 'learningareabase',
  secteurdebutantbase: 'learningareabase',
};

function canonicalTrailKey(k: string): string {
  const normalized = k.replace(/avenue/g, 'ave');
  return TRAIL_ALIAS_MAP[normalized] || normalized;
}

function stripParentheticals(str: string): string {
  return (str || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractSectionDir(str: string): 'upper' | 'lower' | 'mid' | null {
  const s = (str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (/\b(upper|haut)\b/.test(s)) return 'upper';
  if (/\b(lower|bas)\b/.test(s)) return 'lower';
  if (/\b(mid|middle)\b/.test(s)) return 'mid';
  return null;
}

function baseTrailKey(str: string): string {
  const stripped = stripParentheticals(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(upper|lower|mid|middle|haut|bas)\b/g, ' ');
  return canonicalTrailKey(normKey(stripped));
}

function cleanLiftKey(str: string): string {
  if (!str) return '';
  const raw = str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&amp;/g, 'and')
    .replace(/&/g, 'and')
    .replace(/&#039;|['’`]/g, '')
    .replace(/\bfree\s+access\b/g, ' ')
    .replace(/^[#]?\d+[a-z]?\s*(?=\(|[a-z])/i, '')
    .replace(/[()]/g, ' ');
  const stripped = raw
    .replace(
      /\b(\d+\s*person|\d+\s*pack|six\s*pack|quad|quadruple|sextuple|triple|double|surface|chairlift|chair|express|xpress|high\s*speed|luxury|fixed\s*grip|conveyor|carpet|gondola|gondolas|telecabine|telecabines|telesiege|teleski|tapis|magique|platter|t-bar|lift|versant|mont|mt|du|de|des|la|le|l|d|the|ii|i)\b/g,
      ' '
    )
    .replace(/[^a-z0-9]+/g, '');
  if (stripped.length >= 2) return LIFT_ALIAS_MAP[stripped] || stripped;
  const fallback = raw.replace(/[^a-z0-9]+/g, '');
  return LIFT_ALIAS_MAP[fallback] || fallback;
}

function pickPreferredTrail(matches: TrailItem[]): TrailItem | undefined {
  if (!matches.length) return undefined;
  return (
    matches.find((t) => t.status === 'open' && t.groomed) ||
    matches.find((t) => t.status === 'open') ||
    matches[0]
  );
}

function pickPreferredLift(matches: LiftItem[]): LiftItem | undefined {
  if (!matches.length) return undefined;
  return matches.find((l) => l.status === 'open') || matches[0];
}

/**
 * Matches a GeoJSON feature (trail or lift) from OpenStreetMap against the live resort status list
 */
export function matchLiftStatus(
  osmProps: Record<string, any>,
  resort: ResortData
): LiftItem | undefined {
  const osmName = String(osmProps.name || '');
  const key = osmProps.normName || normKey(osmName);
  const aliasedKey = LIFT_ALIAS_MAP[key] || key;
  const lType = String(osmProps.liftType || '').toLowerCase();

  // 1. Exact normName (or direct alias) match first
  const exact = pickPreferredLift(
    resort.lifts.filter((l) => {
      if (!l.normName) return false;
      const lk = LIFT_ALIAS_MAP[l.normName] || l.normName;
      return l.normName === key || lk === aliasedKey;
    })
  );
  if (exact) return exact;

  // 2. Cleaned lift key match (handles Bromont "#4 (L'Express du Village)", Big White "(free access)"/"6 Pack"/"Double", Tremblant "Le Soleil"/"Équilibre 1/2")
  const cKey = cleanLiftKey(osmName || key);
  if (cKey.length >= 3) {
    const cleanMatches = resort.lifts.filter((l) => {
      const lc = cleanLiftKey(l.name);
      if (lc === cKey) return true;
      // Ignore trailing section digit (e.g. Équilibre 1/2 <-> Équilibre I/II)
      const cNoTrailNum = cKey.replace(/\d+$/, '');
      const lcNoTrailNum = lc.replace(/\d+$/, '');
      return cNoTrailNum.length >= 4 && cNoTrailNum === lcNoTrailNum;
    });
    const bestClean = pickPreferredLift(cleanMatches);
    if (bestClean) return bestClean;
  }

  // 3. Single-gondola resort match (e.g. Sunshine Gondola I & II <-> official "Gondola")
  if (lType === 'gondola') {
    const gondolas = resort.lifts.filter(
      (l) => l.liftType === 'gondola' || /gondola|telecabine/i.test(l.name)
    );
    if (gondolas.length === 1) return gondolas[0];
  }

  // 4. Magic carpet / beginner area grouped lift fallback (e.g. Big White "Beginner Area Lifts", Bromont "Tapis Magique", Le Massif "Magic carpet base/summit")
  const isCarpetOsm =
    lType === 'magic_carpet' || /carpet|tapis\s*magique|magic|kids/i.test(osmName);
  if (isCarpetOsm) {
    const carpetMatches = resort.lifts.filter(
      (l) =>
        l.liftType === 'magic_carpet' ||
        /beginner\s*area|magic\s*carpet|tapis\s*magique|sunny\s*carpet/i.test(l.name)
    );
    if (carpetMatches.length > 0) {
      // If OSM name shares a distinct word (e.g. "sunny", "magic", "equilibre"), prefer those first
      const namedMatch = pickPreferredLift(
        carpetMatches.filter((l) => {
          const ln = cleanLiftKey(l.name);
          return (
            ln === cKey ||
            (cKey.length >= 4 && (ln.includes(cKey) || cKey.includes(ln))) ||
            /beginnerarea/i.test(l.normName) ||
            /tapismagique/i.test(l.normName) ||
            /^magic(base|summit)?$/i.test(l.normName)
          );
        })
      );
      if (namedMatch) return namedMatch;
    }
  }

  // 5. Controlled match ignoring leading lift number
  const noNumKey = key.replace(/^\d+[a-z]?/, '');
  if (noNumKey.length >= 4) {
    const numMatch = pickPreferredLift(
      resort.lifts.filter((l) => {
        if (!l.normName || l.liftType === 'magic_carpet') return false;
        const ln = l.normName.replace(/^\d+[a-z]?/, '');
        return ln === noNumKey || (ln.length >= 5 && (ln.includes(noNumKey) || noNumKey.includes(ln)));
      })
    );
    if (numMatch) return numMatch;
  }

  return undefined;
}

export function matchTrailStatus(
  osmProps: Record<string, any>,
  resort: ResortData
): TrailItem | undefined {
  if (osmProps.isUnnamed) return undefined;
  const osmName = String(osmProps.name || '');
  const rawKey = osmProps.normName || normKey(osmName);
  if (!rawKey) return undefined;

  // 1. Exact canonical key match
  const targetKey = canonicalTrailKey(rawKey);
  const exact = resort.trails.find((t) => canonicalTrailKey(t.normName) === targetKey);
  if (exact) return exact;

  // 2. Parenthetical-stripped exact match (e.g. "L'Oie Blanche (Pente école)" <-> "L'Oie Blanche")
  const noParenKey = canonicalTrailKey(normKey(stripParentheticals(osmName)));
  if (noParenKey.length >= 3) {
    const parenMatches = resort.trails.filter(
      (t) => canonicalTrailKey(normKey(stripParentheticals(t.name))) === noParenKey
    );
    if (parenMatches.length > 0) return pickPreferredTrail(parenMatches);
  }

  // 3. Plural 's' tolerance for longer trail names (e.g. "Christmas Tree" <-> "Christmas Trees")
  if (targetKey.length >= 5) {
    const singularTarget = targetKey.endsWith('s') ? targetKey.slice(0, -1) : targetKey;
    const pluralMatch = resort.trails.find((t) => {
      const tk = canonicalTrailKey(t.normName);
      if (tk.length < 5) return false;
      const singularT = tk.endsWith('s') ? tk.slice(0, -1) : tk;
      return singularT === singularTarget;
    });
    if (pluralMatch) return pluralMatch;
  }

  // 4. Section-stripped base match (Upper / Lower / Mid / Haut / Bas)
  const osmBase = baseTrailKey(osmName);
  if (osmBase.length >= 4) {
    const osmDir = extractSectionDir(osmName);
    const sameBase = resort.trails.filter((t) => baseTrailKey(t.name) === osmBase);
    if (sameBase.length > 0) {
      if (osmDir) {
        const sameDir = sameBase.filter((t) => extractSectionDir(t.name) === osmDir);
        if (sameDir.length > 0) return pickPreferredTrail(sameDir);
        const undirected = sameBase.filter((t) => extractSectionDir(t.name) === null);
        if (undirected.length > 0) return pickPreferredTrail(undirected);
      } else {
        return pickPreferredTrail(sameBase);
      }
    }
  }

  return undefined;
}
