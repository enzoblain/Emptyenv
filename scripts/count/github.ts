// Read-only GitHub REST calls that wait for the rate limit instead of failing.
// The token is only ever put in the request header.

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A client for `GET` requests on api.github.com. */
export function github(token: string, log: (line: string) => void) {
  /**
   * @returns the response, or `null` when the repository is gone, empty or blocked.
   * @throws on any other error, after five attempts for network and server errors.
   */
  return async function get(path: string, accept = "application/vnd.github+json"): Promise<Response | null> {
    for (let failures = 0; ; ) {
      let response: Response;
      try {
        response = await fetch(`https://api.github.com${path}`, {
          headers: { authorization: `Bearer ${token}`, accept, "user-agent": "problem-count" },
          signal: AbortSignal.timeout(60_000),
        });
      } catch (error) {
        if (++failures === 5) throw error;
        await wait(2000 * failures);
        continue;
      }
      if (response.ok) return response;
      const retryAfter = Number(response.headers.get("retry-after"));
      const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
      if ((response.status === 403 || response.status === 429) && (retryAfter || exhausted)) {
        const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
        const delay = retryAfter ? retryAfter * 1000 : Math.max(reset - Date.now(), 0) + 1000;
        log(`rate limit: waiting ${Math.ceil(delay / 1000)} s`);
        await wait(delay);
      } else if (response.status === 403 && /rate limit/i.test(await response.clone().text())) {
        // The secondary limit does not always say how long to wait.
        log("rate limit: waiting 60 s");
        await wait(60_000);
      } else if (response.status >= 500 && ++failures < 5) {
        await wait(2000 * failures);
      } else if ([404, 409, 451].includes(response.status) || response.status === 403) {
        return null;
      } else {
        throw new Error(`GitHub answered ${response.status} to ${path.split("?")[0]!.split("/")[1]}`);
      }
    }
  };
}
