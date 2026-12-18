import 'server-only';
import { deriveReading, strainOf, type ReadingInput, type Source } from '@/lib/client/reading';
import { formatStat, isFailed } from '@/lib/client/stats';
import { conditionWord } from '@/lib/client/weather';
import type {
  CronResponse,
  ServicesResponse,
  ServiceStatus,
  StatusResponse,
  SystemResponse,
  WidgetFeed,
  WidgetFeedService,
  WidgetsResponse,
} from '@/lib/shared/contract';
import { ENDPOINTS } from '@/lib/shared/endpoints';
import { createTtlCache } from './cache';
import { getConfigWatcher } from './config/services';
import { loadEnv, type ServerEnv } from './env';
import { getSeed } from './seed';
import { shared } from './shared';

// `/widget.json`: the Overview flattened for a home-screen widget. The sentence, the orb and the
// host words come from `deriveReading`, the function the page draws with, so the two never
// disagree. Everything here is public: no addresses but https ones under the zone, no ports,
// containers, links or viewing activity; a cron job is named only where the sentence names it
// (when it failed).

/** How long the upstream-backed sources may take, in total; a widget can wait for them. */
export const FEED_BUDGET_MS = 4_000;
/** One build serves every request for this long. */
export const FEED_TTL_MS = 30_000;

const CURRENCY = /^[A-Z]{3}$/;

const finite = (v: number | null | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v);
const whole = (v: number | null | undefined): number | null => (finite(v) ? Math.round(v) : null);
const fraction = (percent: number | null | undefined): number =>
  Math.round(Math.min(100, Math.max(0, finite(percent) ? percent : 0))) / 100;

function statusWord(s: ServiceStatus | undefined): WidgetFeedService['status'] {
  switch (s) {
    case 'healthy':
    case 'starting':
      return 'up';
    case 'degraded':
      return 'degraded';
    case 'unhealthy':
      return 'down';
    case 'stopped':
      return 'stopped';
    default:
      return 'unknown';
  }
}

/** The origin of an https address under `zone` (not the apex itself); anything else is left out. */
export function publicUrl(url: string | null, zone: string | undefined): string | undefined {
  if (!url || !zone) return undefined;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const z = zone.toLowerCase().replace(/\.$/, '');
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return undefined;
  return u.hostname.endsWith(`.${z}`) ? `https://${u.hostname}/` : undefined;
}

function weatherOf(
  w: WidgetsResponse['weather'] | undefined,
  sky: string | null,
): WidgetFeed['weather'] {
  if (!w || w.state !== 'ok' || !finite(w.temperature)) return undefined;
  return {
    place: w.label,
    temp: Math.round(w.temperature),
    unit: w.unit === 'celsius' ? 'C' : 'F',
    condition: w.condition ?? 'unknown',
    summary: conditionWord(w.condition),
    isDay: w.isDay,
    windSpeed: whole(w.windSpeed),
    windUnit: w.windUnit,
    text: sky ?? '',
  };
}

function marketsOf(widgets: WidgetsResponse | undefined): WidgetFeed['markets'] {
  const lines = (widgets?.standalone ?? [])
    .filter((w) => w.type === 'coinmarketcap' && !isFailed(w.state))
    .flatMap((w) => w.stats)
    .flatMap((stat) =>
      typeof stat.value === 'number' && stat.unit !== null && CURRENCY.test(stat.unit)
        ? [
            {
              name: stat.label,
              price: stat.value,
              currency: stat.unit,
              change24hPct: finite(stat.changePercent?.['24h'])
                ? Math.round(stat.changePercent['24h'] * 100) / 100
                : null,
              priceText: formatStat(stat),
            },
          ]
        : [],
    );
  return lines.length > 0 ? lines : undefined;
}

/** Which service addresses may show: ids listed in iris.yaml `feed.urls`, https under `zone`. */
export type FeedAddresses = { zone: string | undefined; urls: readonly string[] };

/** The feed from the same inputs the page reads with. */
export function buildWidgetFeed(input: ReadingInput, addresses: FeedAddresses): WidgetFeed {
  const listed = new Set(addresses.urls);
  const reading = deriveReading(input);
  const use = <T>(source: Source, value: T | undefined): T | undefined =>
    input.unavailable.has(source) ? undefined : value;
  const status = use('status', input.status);
  const cron = use('cron', input.cron);
  const system = use('system', input.system);
  const widgets = use('widgets', input.widgets);
  const blind = 'unavailable' in reading.circle;

  const services: WidgetFeedService[] = (use('services', input.services)?.groups ?? []).flatMap(
    (g) =>
      g.services.map((s) => {
        const url = listed.has(s.id) ? publicUrl(s.url, addresses.zone) : undefined;
        return {
          id: s.id,
          name: s.name,
          group: g.name,
          status: statusWord(status?.services[s.id]?.status),
          watched: s.hidden === true,
          ...(url ? { url } : {}),
        };
      }),
  );
  const shown = services.filter((s) => !s.watched);
  const watched = services.filter((s) => s.watched);
  const down = (s: WidgetFeedService) => s.status === 'down';
  const jobsFailed = cron?.jobs.filter((j) => j.result === 'failed').length ?? 0;
  const anyDown = services.some(down);
  const anyDegraded = services.some((s) => s.status === 'degraded');

  const hostKnown = system?.source.state === 'ok';
  const disks = hostKnown ? system.disks.map((d) => d.percent).filter(finite) : [];
  const sky = reading.omens.sky !== null && 'text' in reading.omens.sky ? reading.omens.sky : null;

  const weather = weatherOf(widgets?.weather, sky?.text ?? null);
  const markets = marketsOf(widgets);
  return {
    version: 1,
    generatedAt: input.now.toISOString(),
    reading: reading.segments.map((s) => s.text).join(''),
    segments: reading.segments.map((s) => ({ text: s.text, kind: s.kind ?? 'plain' })),
    eyebrow: reading.eyebrow,
    summary: {
      state: blind
        ? 'unknown'
        : anyDown
          ? 'down'
          : anyDegraded || jobsFailed > 0
            ? 'degraded'
            : 'well',
      disturbance: reading.wrong,
      servicesTotal: shown.length,
      servicesWell: shown.filter((s) => !down(s)).length,
      servicesDown: shown.filter(down).length,
      servicesDegraded: shown.filter((s) => s.status === 'degraded').length,
      watched: watched.length,
      watchedDown: watched.filter(down).length,
      jobsFailed,
      jobsOverdue: cron?.jobs.filter((j) => j.flag === 'overdue').length ?? 0,
    },
    services,
    host: {
      state: !hostKnown ? 'unknown' : reading.straining ? 'straining' : 'calm',
      cpu: hostKnown ? whole(system.cpu.percent) : null,
      memory: hostKnown ? whole(system.memory.percent) : null,
      tempC: hostKnown ? whole(system.temperature?.celsius) : null,
      uptimeSec: hostKnown ? whole(system.uptimeSeconds) : null,
      diskPercent: disks.length > 0 ? Math.round(Math.max(...disks)) : null,
      strain: strainOf(system),
    },
    orb: {
      colour: reading.colour,
      hex: reading.ball.color,
      motion: reading.ball.motion,
      crackle: fraction(hostKnown ? system.cpu.percent : null),
      dust: fraction(hostKnown ? system.memory.percent : null),
    },
    ...(weather ? { weather } : {}),
    ...(markets ? { markets } : {}),
  };
}

let env: ServerEnv | undefined;
const cache = shared('widget-feed:cache', createTtlCache);

/** The feed, built at most once per `FEED_TTL_MS` however many widgets ask. */
export async function getWidgetFeed(): Promise<WidgetFeed> {
  const r = await cache.get('feed', FEED_TTL_MS, async () => {
    const now = Date.now();
    const { data } = await getSeed(now, FEED_BUDGET_MS);
    const cron = data[ENDPOINTS.cron] as CronResponse | undefined;
    const input: ReadingInput = {
      services: data[ENDPOINTS.services] as ServicesResponse | undefined,
      status: data[ENDPOINTS.status] as StatusResponse | undefined,
      cron,
      system: data[ENDPOINTS.system] as SystemResponse | undefined,
      widgets: data[ENDPOINTS.widgets] as WidgetsResponse | undefined,
      now: new Date(now),
      timeZone: cron?.timezone || undefined,
      unavailable: new Set(
        (['services', 'status', 'cron', 'system', 'widgets'] as const).filter(
          (s) => data[ENDPOINTS[s]] === undefined,
        ),
      ),
    };
    env ??= loadEnv();
    const { urls } = getConfigWatcher().get().iris.config.feed;
    return buildWidgetFeed(input, { zone: env.zone, urls });
  });
  if (r.value === null) throw r.error ?? new Error('widget feed unavailable');
  return r.value;
}
