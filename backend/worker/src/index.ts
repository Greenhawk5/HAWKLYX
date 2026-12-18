import { HawklyxCoordinator } from "./coordinator";
import { CoordinatorClient, Env } from "./types";

export { HawklyxCoordinator };

function jsonResponse(data: unknown, status: number = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      ...extraHeaders,
    },
  });
}

function operatorJsonResponse(data: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

async function hasValidOperatorToken(request: Request, configuredToken?: string): Promise<boolean> {
  const authorization = request.headers.get("Authorization") || "";
  const provided = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const expected = configuredToken || "";
  if (provided.length > 256 || expected.length > 256) return false;

  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const subtleWithCompare = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBuffer, b: ArrayBuffer) => boolean;
  };
  let equal: boolean;
  if (subtleWithCompare.timingSafeEqual) {
    equal = subtleWithCompare.timingSafeEqual.call(crypto.subtle, providedHash, expectedHash);
  } else {
    // Fixed-size digests keep the fallback work independent of token length.
    const providedBytes = new Uint8Array(providedHash);
    const expectedBytes = new Uint8Array(expectedHash);
    let difference = 0;
    for (let index = 0; index < providedBytes.length; index++) {
      difference |= providedBytes[index] ^ expectedBytes[index];
    }
    equal = difference === 0;
  }
  return equal && expected.length >= 32;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    try {
      // Temporary, bearer-authenticated diagnostics. This route bypasses CORS
      // and all public route handling, and its DO method performs SELECTs only.
      if (pathname === "/__operator/quota-diagnostics") {
        if (request.method !== "GET" || !(await hasValidOperatorToken(request, env.HAWKLYX_DIAGNOSTIC_TOKEN))) {
          return operatorJsonResponse({ error: "Not Found" }, 404);
        }
        if (!env.COORDINATOR) {
          return operatorJsonResponse({ error: "Diagnostic coordinator unavailable" }, 503);
        }
        try {
          const coordinator = env.COORDINATOR.getByName("global") as unknown as CoordinatorClient;
          return operatorJsonResponse(await coordinator.getQuotaDiagnostics());
        } catch {
          return operatorJsonResponse({ error: "Diagnostic state unavailable" }, 503);
        }
      }

      // Operator-triggered recovery is separate from read-only diagnostics and
      // requires its own secret, an explicit slot, and a one-use operation ID.
      if (pathname === "/__operator/price-fetch-once") {
        if (request.method !== "POST" || !(await hasValidOperatorToken(request, env.HAWKLYX_OPERATOR_TOKEN))) {
          return operatorJsonResponse({ error: "Not Found" }, 404);
        }
        if (!env.COORDINATOR) {
          return operatorJsonResponse({ error: "Coordinator unavailable" }, 503);
        }

        let payload: unknown;
        try {
          payload = await request.json();
        } catch {
          return operatorJsonResponse({ error: "Invalid request" }, 400);
        }
        if (!payload || typeof payload !== "object") {
          return operatorJsonResponse({ error: "Invalid request" }, 400);
        }
        const { slot, operation_id: operationId } = payload as Record<string, unknown>;
        if (!Number.isInteger(slot) || Number(slot) < 1 || Number(slot) > 5 ||
          typeof operationId !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operationId)) {
          return operatorJsonResponse({ error: "A valid account slot and unique operation_id are required" }, 400);
        }
        try {
          const coordinator = env.COORDINATOR.getByName("global") as unknown as CoordinatorClient;
          const result = await coordinator.handleOperatorPriceFetchOnce(Number(slot), operationId);
          return operatorJsonResponse(result, result.status === "attempted" ? 200 : 409);
        } catch {
          return operatorJsonResponse({ error: "Operator price attempt failed safely" }, 503);
        }
      }

      // 1. Handle CORS Preflight
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
            "Access-Control-Max-Age": "86400",
          },
        });
      }

      // 2. Restrict HTTP methods to GET (and OPTIONS above)
      if (request.method !== "GET") {
        return jsonResponse(
          {
            error: "Method Not Allowed",
            message: `HTTP method ${request.method} is not permitted.`,
          },
          405,
          { Allow: "GET, OPTIONS" }
        );
      }

      // 3. Request URL abuse protection
      if (request.url.length > 2048) {
        return jsonResponse(
          {
            error: "URI Too Long",
            message: "Request URL exceeds the maximum permitted length of 2048 characters.",
          },
          414
        );
      }

      // 4. Verify route mapping before coordinator invocation
      const isPriceRoute = pathname === "/api/v1/price/latest" || pathname === "/" || pathname === "/price";
      const isHealthRoute = pathname === "/health";
      const isHistoryRoute = pathname === "/api/v1/price/history" || pathname === "/price/history" || pathname === "/history";

      if (!isPriceRoute && !isHealthRoute && !isHistoryRoute) {
        return jsonResponse(
          {
            error: "Not Found",
            message: `Route ${pathname} not found on HAWKLYX Edge Service`,
          },
          404
        );
      }

      // 5. Enforce Durable Object coordinator requirement
      // Fail closed with a safe 503 if COORDINATOR binding is missing; NEVER fall back to in-memory state
      if (!env.COORDINATOR) {
        const nowIso = new Date().toISOString();
        if (isHealthRoute) {
          return jsonResponse(
            {
              status: "exhausted",
              service: "HAWKLYX Edge Service",
              version: "1.0.0",
              configured_accounts: 0,
              active_accounts: 0,
              total_requests_today: 0,
              daily_budget: parseInt(env.GLOBAL_DAILY_BUDGET || "300", 10),
              has_cached_observation: false,
              last_successful_fetch: null,
              cache_age_seconds: null,
              accounts: [],
              message: "Coordination service binding is unavailable.",
            },
            503
          );
        }

        if (isHistoryRoute) {
          return jsonResponse(
            {
              status: "empty",
              instrument: "BRENT_CRUDE_USD",
              currency: "USD",
              unit: "USD / barrel",
              range: "30d",
              resolution: "hourly",
              collection_start_date: null,
              earliest_timestamp: null,
              latest_timestamp: null,
              count: 0,
              points: [],
              summary: null,
              is_partial: false,
              server_time: nowIso,
              message: "Coordination service binding is unavailable.",
            },
            503
          );
        }

        return jsonResponse(
          {
            status: "no_data",
            data: null,
            message: "Coordination service is unavailable. Please try again later.",
            next_refresh_allowed_at: nowIso,
            server_time: nowIso,
          },
          503
        );
      }

      const coordinator = env.COORDINATOR.getByName("global") as unknown as CoordinatorClient;

      // 6. Route: /health
      if (isHealthRoute) {
        const health = await coordinator.getHealth();
        return jsonResponse(health, 200);
      }

      // 7. Route: History endpoint (strictly read-only, 0 upstream requests)
      if (isHistoryRoute) {
        const range = url.searchParams.get("range") || undefined;
        const resolution = url.searchParams.get("resolution") || undefined;
        const instrument = url.searchParams.get("instrument") || undefined;
        const result = await coordinator.handleHistoryRequest({ range, resolution, instrument });
        return jsonResponse(result.body, result.status);
      }

      // 8. Route: Price endpoints (serve shared backend cache; manual forced refresh disabled)
      const result = await coordinator.handlePriceRequest({
        force: false,
        requestClass: "automatic",
        triggerSource: "client",
      });
      return jsonResponse(result.body, result.status);
    } catch {
      if (pathname === "/__operator/quota-diagnostics") {
        return operatorJsonResponse({ error: "Diagnostic state unavailable" }, 503);
      }
      // Top-level defense: fail closed safely without leaking internal paths or secrets
      const nowIso = new Date().toISOString();
      if (pathname === "/health") {
        return jsonResponse(
          {
            status: "exhausted",
            service: "HAWKLYX Edge Service",
            version: "1.0.0",
            configured_accounts: 0,
            active_accounts: 0,
            total_requests_today: 0,
            daily_budget: parseInt(env.GLOBAL_DAILY_BUDGET || "300", 10),
            has_cached_observation: false,
            last_successful_fetch: null,
            cache_age_seconds: null,
            accounts: [],
            message: "Coordination service is temporarily unavailable.",
          },
          503
        );
      }

      if (pathname.includes("/history")) {
        return jsonResponse(
          {
            status: "empty",
            instrument: "BRENT_CRUDE_USD",
            currency: "USD",
            unit: "USD / barrel",
            range: "30d",
            resolution: "hourly",
            collection_start_date: null,
            earliest_timestamp: null,
            latest_timestamp: null,
            count: 0,
            points: [],
            summary: null,
            is_partial: false,
            server_time: nowIso,
            message: "Coordination service is temporarily unavailable.",
          },
          503
        );
      }

      return jsonResponse(
        {
          status: "no_data",
          data: null,
          message: "Coordination service is temporarily unavailable. Please try again later.",
          next_refresh_allowed_at: nowIso,
          server_time: nowIso,
        },
        503
      );
    }
  },

  /**
   * Autonomous Cloudflare Cron Trigger entrypoint.
   * Invoked every 5 minutes to coordinate price collection, cache warming,
   * and hourly historical persistence while respecting market state, cooldowns,
   * coalescing, and per-key/daily quota budgets.
   */
  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    if (!env.COORDINATOR) {
      console.error("[HAWKLYX Scheduled] COORDINATOR Durable Object binding is unavailable.");
      return;
    }

    const coordinator = env.COORDINATOR.getByName("global") as unknown as CoordinatorClient;
    try {
      await coordinator.handlePriceRequest({ force: false, requestClass: "automatic", triggerSource: "cron" });
    } catch (err: unknown) {
      console.error("[HAWKLYX Scheduled] Automatic price collection failed:", err);
    }
  },
};

