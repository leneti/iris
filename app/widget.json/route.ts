import { getWidgetFeed } from '@/lib/server/widget';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// A public digest for home-screen widgets: the one path Cloudflare Access lets through without
// sign-in. No request input is read; the body is built from the same sources as the Overview.
export async function GET() {
  return Response.json(await getWidgetFeed(), {
    headers: {
      'Cache-Control': 'public, max-age=30',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
