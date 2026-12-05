// Serves the app's own API from the in-browser engine, for the /demo page.
//
// The real interface fetches /api/... and knows nothing about the demo. While the demo page is
// open, those requests are answered here instead of by the server, with the same response shapes
// as the route handlers under app/api. Every other request goes to the network untouched.

import type { DemoAction, DealDraftInput, DemoEngine } from "./engine";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const fail = (message: string, status: number) => json({ ok: false, error: { message } }, status);

/** Install the stand-in. Returns the function that removes it. */
export function installDemoApi(engine: DemoEngine): () => void {
  const network = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input), window.location.origin);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) return network(input, init);

    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const path = url.pathname.replace(/\/+$/, "");
    const body = async (): Promise<Record<string, unknown>> => {
      try {
        const raw = typeof init?.body === "string" ? init.body : request ? await request.clone().text() : "";
        const parsed: unknown = JSON.parse(raw || "{}");
        return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    };

    if (method === "GET") {
      if (path === "/api/config") return json(engine.config());
      if (path === "/api/campaigns") return json({ campaigns: engine.campaigns() });
      if (path === "/api/proposals") return json({ proposals: engine.proposals() });
      if (path === "/api/links") return json({ ok: true, links: engine.links(url.searchParams.get("campaign") ?? undefined) });
      if (path === "/api/campaign") {
        const detail = engine.detail(url.searchParams.get("address") ?? "");
        return detail ? json(detail) : json({ error: "Campaign not found on this cluster" }, 404);
      }
    }

    if (method === "POST") {
      if (path === "/api/tx") return json(engine.action((await body()) as unknown as DemoAction));

      if (path === "/api/proposals") {
        const data = await body();
        if (data.op === "create") {
          const draft = data as unknown as DealDraftInput;
          if (typeof draft.title !== "string" || !draft.title.trim()) return fail("Deal name is required", 400);
          if (!Array.isArray(draft.terms) || draft.terms.length === 0) return fail("Add at least one term", 400);
          return json({ ok: true, proposal: engine.propose(draft) });
        }
        if (data.op === "decline") engine.decline(String(data.id));
        else if (data.op === "withdraw") engine.withdraw(String(data.id));
        else return fail(`Unknown operation "${String(data.op)}"`, 400);
        return json({ ok: true });
      }

      if (path === "/api/links") {
        const data = await body();
        const link = engine.createLink(String(data.campaign), Number(data.termIndex));
        return link ? json({ ok: true, code: link.code, url: link.url, link }) : fail("Tracked links are only for per-unit terms.", 400);
      }

      const claim = /^\/api\/links\/([^/]+)\/claim$/.exec(path);
      if (claim) {
        const attempt = engine.fileFromLink(decodeURIComponent(claim[1]));
        return attempt ? json({ ok: true, waiting: attempt.status === "waiting", claim: attempt }) : fail("Unknown tracked link.", 404);
      }
    }

    return fail("This request is not part of the demo.", 404);
  };

  return () => {
    window.fetch = network;
  };
}
