// Bugfork integration, added to RSSHub as lib/bugfork.ts. It captures failed requests with the pages they read.
// In replay mode the recorded pages are served instead of the network.
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';

import type { Context, MiddlewareHandler } from 'hono';

import { createHook, hono, replayed } from '/opt/capsule/hook.mjs';

type Page = { url: string; status: number; body: string };

const replay = process.env.CAPSULE_MODE === 'replay';
/** Set by our local check only: the pages then come from a small fixture server, not from the website. */
const fixture = process.env.UPSTREAM_FIXTURE;
const pages = new AsyncLocalStorage<Page[]>();

const bugfork = createHook({ name: 'rsshub', runtime: 'node24' }, { keep: ['upstream_responses.url', 'upstream_responses.body'] });
bugfork.state('upstream', () => ({ upstream_responses: pages.getStore() ?? [] }));
bugfork.environment(() => ({ services: [], app: { image: process.env.APP_IMAGE, node: process.versions.node } }));
const hooks = hono(bugfork);

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
    const read = pages.getStore();
    if (!read) {
        return realFetch(input, init);
    }
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (replay) {
        const page = (JSON.parse(readFileSync('/tmp/upstream-responses.json', 'utf8')) as Page[]).find((p) => p.url === url.href);
        if (!page) {
            throw new Error(`No recorded response for ${url.href}`);
        }
        return new Response(page.body, { status: page.status, headers: { 'content-type': 'text/html' } });
    }
    const response = await realFetch(fixture ? fixture + url.pathname + url.search : input, init);
    const body = await response.clone().text();
    if (body.length <= 200_000) {
        read.push({ url: url.href, status: response.status, body });
    }
    return response;
};

export const bugforkMiddleware: MiddlewareHandler = (ctx, next) => pages.run([], () => hooks.middleware(ctx, next));

export function captureError(error: Error, ctx: Context) {
    replayed(error, ctx.req.header('x-capsule-request-id'));
    void hooks.onError(error, ctx);
}
