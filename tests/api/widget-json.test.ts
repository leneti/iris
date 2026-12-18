import { ENDPOINTS } from '@/lib/shared/endpoints';
import { WidgetFeed } from '@/lib/shared/contract';
import { calm } from '../helpers/reading';

vi.mock('@/lib/server/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  registerSecret: vi.fn(),
}));

vi.mock('@/lib/server/config/services', () => ({
  getConfigWatcher: () => ({
    get: () => ({ iris: { config: { feed: { urls: ['alpha'] } }, warnings: [] } }),
  }),
}));

const getSeed = vi.fn();
vi.mock('@/lib/server/seed', () => ({ getSeed: (...args: unknown[]) => getSeed(...args) }));

function seedOf(drop: string[] = []) {
  const i = calm();
  const data: Record<string, unknown> = {
    [ENDPOINTS.services]: i.services,
    [ENDPOINTS.status]: i.status,
    [ENDPOINTS.cron]: i.cron,
    [ENDPOINTS.system]: i.system,
    [ENDPOINTS.widgets]: i.widgets,
  };
  for (const key of drop) delete data[key];
  return { now: Date.now(), data };
}

beforeEach(() => {
  vi.resetModules();
  globalThis.__irisShared = undefined;
  getSeed.mockReset();
  vi.stubEnv('IRIS_ZONE', 'example.invalid');
});
afterEach(() => {
  vi.unstubAllEnvs();
  globalThis.__irisShared = undefined;
});

test('exports: nodejs, dynamic, GET only, no request input', async () => {
  const route = await import('@/app/widget.json/route');
  expect(route.runtime).toBe('nodejs');
  expect(route.dynamic).toBe('force-dynamic');
  expect(route.GET.length).toBe(0);
  expect(Object.keys(route).filter((k) => /^(POST|PUT|PATCH|DELETE)$/.test(k))).toEqual([]);
});

test('answers JSON a widget may cache for 30 s, from any origin', async () => {
  getSeed.mockResolvedValue(seedOf());
  const { GET } = await import('@/app/widget.json/route');
  const res = await GET();
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toMatch(/^application\/json/);
  expect(res.headers.get('cache-control')).toBe('public, max-age=30');
  expect(res.headers.get('access-control-allow-origin')).toBe('*');
  const body = WidgetFeed.parse(await res.json());
  expect(body.summary.state).toBe('well');
  expect(body.services[0]?.url).toBe('https://alpha.example.invalid/');
  expect(body.services.filter((s) => s.url !== undefined)).toHaveLength(1);
  expect(getSeed).toHaveBeenCalledWith(expect.any(Number), 4_000);
});

test('one build serves repeated requests', async () => {
  getSeed.mockResolvedValue(seedOf());
  const { GET } = await import('@/app/widget.json/route');
  await GET();
  await GET();
  expect(getSeed).toHaveBeenCalledTimes(1);
});

test('a source that did not answer reads as unavailable, not loading', async () => {
  getSeed.mockResolvedValue(seedOf([ENDPOINTS.system, ENDPOINTS.widgets]));
  const { GET } = await import('@/app/widget.json/route');
  const body = WidgetFeed.parse(await (await GET()).json());
  expect(body.host.state).toBe('unknown');
  expect(body.weather).toBeUndefined();
  expect(body.reading).toMatch(/All 3 of your services are well/);
});

test('the body stays small', async () => {
  getSeed.mockResolvedValue(seedOf());
  const { GET } = await import('@/app/widget.json/route');
  expect((await (await GET()).text()).length).toBeLessThan(20_000);
});
