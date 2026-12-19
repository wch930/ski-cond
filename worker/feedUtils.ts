import { REGIONAL_STATIC_CATALOGS } from './regionalCatalogs.ts';

export type Difficulty = 'green' | 'blue' | 'black' | 'double-black';

export interface ParsedLift {
  name: string;
  normName: string;
  status: 'open' | 'closed';
  hours: string;
  liftType: string;
  zone: string;
}

export interface ParsedTrail {
  name: string;
  normName: string;
  difficulty: Difficulty;
  groomed: boolean;
  status: 'open' | 'closed';
  zone: string;
}

export interface LiveResortCond {
  overnightCm: number;
  snow24hCm: number;
  snow48hCm: number;
  snow7dCm: number;
  baseCm: number;
  upperBaseCm: number;
  seasonCm: number;
  runsOpen: number;
  runsTotal: number;
  groomedCount: number;
  liftsOpen: number;
  liftsTotal: number;
  tempCurrentC: number | null;
  tempHighC: number | null;
  weatherSummary: string;
  notes: string;
  lastUpdated: string;
  dailyRunReportPdf: string | null;
  dailyGroomingPdf: string | null;
  lifts: ParsedLift[];
  trails: ParsedTrail[];
}

export function normName(str: string): string {
  if (!str) return '';
  const raw = String(str)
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

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  quot: '"',
  nbsp: ' ',
  deg: '°',
  ndash: '–',
  mdash: '—',
  minus: '−',
  hellip: '…',
  rsquo: "'",
  lsquo: "'",
  ldquo: '"',
  rdquo: '"',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  euml: 'ë',
  agrave: 'à',
  acirc: 'â',
  ocirc: 'ô',
  icirc: 'î',
  iuml: 'ï',
  ugrave: 'ù',
  ucirc: 'û',
  ccedil: 'ç',
  Eacute: 'É',
  Egrave: 'È',
  Ecirc: 'Ê',
  Agrave: 'À',
  Ocirc: 'Ô',
  Ccedil: 'Ç',
};

export function decodeEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-zA-Z]+);/g, (full, name) => NAMED_ENTITIES[name] ?? full);
}

export function stripTags(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseNumOrZero(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const m = val.match(/-?\d+(\.\d+)?/);
    if (m) return parseFloat(m[0]);
  }
  return 0;
}

export async function fetchText(url: string, timeoutMs = 8500): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; PowderlineSkiConditions/1.0; +https://github.com/wch930/ski-cond)',
        Accept: 'text/html,application/xhtml+xml,application/xml,application/json;q=0.9,*/*;q=0.8',
        'Cache-Control': 'no-cache',
      },
      cf: {
        cacheTtl: 0,
        cacheEverything: false,
      },
    } as RequestInit);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export function buildStaticFallback(resortId: string, zoneName: string, defaultHours = '9:00am - 4:00pm') {
  const cat = REGIONAL_STATIC_CATALOGS[resortId];
  if (!cat) return { lifts: [] as ParsedLift[], trails: [] as ParsedTrail[] };
  return {
    lifts: cat.lifts.map((l) => ({
      name: l.name,
      normName: l.normName,
      status: 'closed' as const,
      hours: defaultHours,
      liftType: l.liftType,
      zone: zoneName,
    })),
    trails: cat.trails.map((t) => ({
      name: t.name,
      normName: t.normName,
      difficulty: t.difficulty,
      groomed: false,
      status: 'closed' as const,
      zone: zoneName,
    })),
  };
}
