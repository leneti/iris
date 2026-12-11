import 'server-only';
import { z } from 'zod';
import { JobColour } from '@/lib/shared/contract';
import { httpRequest } from '../http';

// GET <cron-status>/cron-status (handoff D1.5): `{ "jobs": [...] }`, each job with name, status,
// lastRun, message and optionally url and colour (the job's chosen dot colour), plus two
// presentation fields (`dot`, `details`) that Iris ignores. One read-only GET with a 3 s timeout; the cache above it makes it one per minute.

export const CRON_STATUS_TIMEOUT_MS = 3000;
const MAX_BYTES = 1024 * 1024;

export type CronStatusJob = {
  name: string;
  status: 'success' | 'warning' | 'failed' | 'unknown';
  lastRun: Date | null;
  /** As the job wrote it. `buildCronResponse` makes it plain text and cuts it. */
  message: string | null;
  /** As the job wrote it. `buildCronResponse` keeps only http and https. */
  url: string | null;
  /** The job's chosen dot colour; null when absent or not one Iris knows. */
  colour: JobColour | null;
};

// zod objects drop keys they do not name, which is how `details` and `dot` go.
const JobSchema = z.object({
  name: z.string().min(1),
  status: z.string(),
  lastRun: z.string().nullish(),
  message: z.string().nullish(),
  url: z.string().nullish(),
  // An unknown colour is dropped, never a reason to reject the list.
  colour: JobColour.nullish().catch(null),
});
const ListSchema = z.array(JobSchema);
// cron-status wraps the list in `jobs`; a bare list is accepted too.
const ResponseSchema = z.union([
  z.object({ jobs: ListSchema }).transform((r) => r.jobs),
  ListSchema,
]);

function parseDate(text: string | null | undefined): Date | null {
  if (!text) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : new Date(ms);
}

export async function fetchCronStatus(url: string): Promise<CronStatusJob[]> {
  const res = await httpRequest({
    url,
    headers: { accept: 'application/json' },
    timeoutMs: CRON_STATUS_TIMEOUT_MS,
    maxBytes: MAX_BYTES,
  });
  if (res.status !== 200) throw new Error(`cron-status answered ${res.status}`);
  const list = ResponseSchema.parse(JSON.parse(res.body.toString('utf8')));
  return list.map((job) => ({
    name: job.name,
    status:
      job.status === 'success' || job.status === 'warning' || job.status === 'failed'
        ? job.status
        : 'unknown',
    lastRun: parseDate(job.lastRun),
    message: job.message ?? null,
    url: job.url ?? null,
    colour: job.colour ?? null,
  }));
}
