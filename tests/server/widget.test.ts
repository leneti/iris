import { WidgetFeed } from '@/lib/shared/contract';
import { buildWidgetFeed, publicUrl } from '@/lib/server/widget';
import { calm, job, withCron, withDown, withStatus, withSystem } from '../helpers/reading';

const ZONE = 'example.invalid';
const ALL = ['alpha', 'beta', 'gamma', 'delta'];
const feed = (input = calm(), urls: string[] = ALL) =>
  WidgetFeed.parse(buildWidgetFeed(input, { zone: ZONE, urls }));

describe('buildWidgetFeed', () => {
  test('a calm host: the page sentence, counts, orb and host figures', () => {
    const f = feed();
    expect(f.version).toBe(1);
    expect(f.reading).toMatch(
      /All 3 of your services are well, and 1 more are watched quietly\. The host is calm\. Cloudy over Hometown, 15°\.$/,
    );
    expect(f.reading).toBe(f.segments.map((s) => s.text).join(''));
    expect(f.segments.some((s) => s.kind === 'fact')).toBe(true);
    expect(f.eyebrow).toBe('the reading');
    expect(f.summary).toEqual({
      state: 'well',
      disturbance: false,
      servicesTotal: 3,
      servicesWell: 3,
      servicesDown: 0,
      servicesDegraded: 0,
      watched: 1,
      watchedDown: 0,
      jobsFailed: 0,
      jobsOverdue: 0,
    });
    expect(f.host).toEqual({
      state: 'calm',
      cpu: 23,
      memory: 61,
      tempC: 54,
      uptimeSec: 1_051_200,
      diskPercent: 40,
      strain: [],
    });
    expect(f.orb).toEqual({
      colour: '4/4 well',
      hex: '#f25bd0',
      motion: 'rise',
      crackle: 0.23,
      dust: 0.61,
    });
  });

  test('services carry group, status, watched and a zone address', () => {
    const f = feed(withStatus(calm(), 'beta', 'stopped'));
    expect(f.services).toEqual([
      {
        id: 'alpha',
        name: 'Alpha',
        group: 'Media',
        status: 'up',
        watched: false,
        url: 'https://alpha.example.invalid/',
      },
      {
        id: 'beta',
        name: 'Beta',
        group: 'Media',
        status: 'stopped',
        watched: false,
        url: 'https://beta.example.invalid/',
      },
      {
        id: 'gamma',
        name: 'Gamma',
        group: 'Home',
        status: 'up',
        watched: false,
        url: 'https://gamma.example.invalid/',
      },
      {
        id: 'delta',
        name: 'Delta',
        group: 'Home',
        status: 'up',
        watched: true,
        url: 'https://delta.example.invalid/',
      },
    ]);
    // Stopped is grey on the page, not down.
    expect(f.summary.servicesWell).toBe(3);
  });

  test('only services listed in feed.urls carry an address; none by default', () => {
    const some = feed(calm(), ['beta', 'nonexistent']);
    expect(some.services.filter((s) => 'url' in s).map((s) => s.id)).toEqual(['beta']);
    expect(feed(calm(), []).services.some((s) => 'url' in s)).toBe(false);
  });

  test('a listed service outside the zone still carries no address', () => {
    const f = WidgetFeed.parse(buildWidgetFeed(calm(), { zone: 'example.com', urls: ALL }));
    expect(f.services.some((s) => 'url' in s)).toBe(false);
  });

  test('a service down: the disturbance sentence, coral orb, down state', () => {
    const f = feed(withDown(calm(), 'beta'));
    expect(f.reading).toMatch(
      /^Something is wrong\. Beta has fallen silent, and 2 of your 3 are still well\./,
    );
    expect(f.eyebrow).toBe('a disturbance');
    expect(f.summary).toMatchObject({
      state: 'down',
      disturbance: true,
      servicesDown: 1,
      servicesWell: 2,
    });
    expect(f.services.find((s) => s.id === 'beta')?.status).toBe('down');
    expect(f.orb).toMatchObject({ hex: '#ff7a6b', motion: 'fall', colour: '3/4 well' });
    expect(f.segments.find((s) => s.kind === 'bad')?.text).toBe('Beta has fallen silent');
  });

  test('a watched service down counts as down', () => {
    const f = feed(withDown(calm(), 'delta'));
    expect(f.summary).toMatchObject({ state: 'down', watchedDown: 1, servicesDown: 0 });
  });

  test('degraded and a failed job make the state degraded', () => {
    expect(feed(withStatus(calm(), 'alpha', 'degraded')).summary).toMatchObject({
      state: 'degraded',
      disturbance: false,
      servicesDegraded: 1,
    });
    const failed = feed(
      withCron(calm(), [
        job({ id: 'nightly-backup', kind: 'maintenance', result: 'failed', flag: 'failed' }),
      ]),
    );
    expect(failed.summary).toMatchObject({ state: 'degraded', disturbance: true, jobsFailed: 1 });
    expect(failed.orb.colour).toBe('4/4 well · 1 failed');
  });

  test('a straining host lists what strains it', () => {
    const f = feed(
      withSystem(calm(), { cpu: 91.4, memory: 85, disks: [{ label: 'Media disk', percent: 95 }] }),
    );
    expect(f.host).toMatchObject({
      state: 'straining',
      cpu: 91,
      diskPercent: 95,
      strain: ['CPU at 91%', 'memory at 85%', 'Media disk at 95% full'],
    });
    expect(f.orb.crackle).toBe(0.91);
  });

  test('host unknown: null figures, a zero orb', () => {
    const f = feed(withSystem(calm(), { state: 'unreachable' }));
    expect(f.host).toEqual({
      state: 'unknown',
      cpu: null,
      memory: null,
      tempC: null,
      uptimeSec: null,
      diskPercent: null,
      strain: [],
    });
    expect(f.orb).toMatchObject({ crackle: 0, dust: 0 });
  });

  test('Docker unreachable: unknown state and the blind sentence', () => {
    const input = calm();
    const f = feed({ ...input, status: { ...input.status!, docker: 'unreachable' } });
    expect(f.summary.state).toBe('unknown');
    expect(f.reading).toMatch(/I can't see the services right now\./);
    expect(f.orb.colour).toBe('—');
  });

  test('weather and markets', () => {
    const f = feed();
    expect(f.weather).toEqual({
      place: 'Hometown',
      temp: 15,
      unit: 'C',
      condition: 'cloudy',
      summary: 'Cloudy',
      isDay: true,
      windSpeed: 3,
      windUnit: 'm/s',
      text: 'Cloudy over Hometown, 15°C, wind 3 m/s from the SW (gusts 6).',
    });
    expect(f.markets).toEqual([
      { name: 'AAA', price: 50.5, currency: 'USD', change24hPct: 1.2, priceText: 'US$50.50' },
      { name: 'BBB', price: 2000, currency: 'USD', change24hPct: -0.5, priceText: 'US$2,000' },
    ]);
  });

  test('widgets unavailable: no weather or markets keys', () => {
    const f = feed({ ...calm(), unavailable: new Set(['widgets'] as const) });
    expect('weather' in f).toBe(false);
    expect('markets' in f).toBe(false);
  });

  test('nothing private: no LAN, container, embed or link fields', () => {
    const body = JSON.stringify(feed());
    for (const word of ['lan', 'container', 'embed', 'wiki', 'icon', 'keywords', 'feed-sync'])
      expect(body).not.toContain(`"${word}`);
    expect(body).not.toContain('wiki.example.invalid');
    expect(body).not.toContain('feed-sync');
  });
});

describe('publicUrl', () => {
  test.each([
    ['https://plex.example.invalid/web', 'https://plex.example.invalid/'],
    ['https://a.b.example.invalid', 'https://a.b.example.invalid/'],
    ['https://example.invalid/', undefined],
    ['http://plex.example.invalid/', undefined],
    ['https://plex.example.invalid:8443/', undefined],
    ['https://user:pw@plex.example.invalid/', undefined],
    ['https://plex.example.com/', undefined],
    ['https://evilexample.invalid/', undefined],
    ['not a url', undefined],
  ])('%s', (url, want) => {
    expect(publicUrl(url, ZONE)).toBe(want);
  });

  test('no zone, no address', () => {
    expect(publicUrl('https://plex.example.invalid/', undefined)).toBeUndefined();
    expect(publicUrl(null, ZONE)).toBeUndefined();
  });
});
