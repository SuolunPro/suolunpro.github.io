import { aliases } from "./sevenm-aliases.ts";

export const SEVENM_SOURCE = "sevenm_verified";
const normalize = (value: unknown) => String(value ?? "").normalize("NFKC").toLowerCase()
  .replace(/[^\p{L}\p{N}]/gu, "");
const canonical = new Map(Object.entries(aliases).map(([name, team]) => [normalize(name), normalize(team)]));
const team = (value: unknown) => canonical.get(normalize(value)) ?? normalize(value);
const field = (body: string, name: string) => new RegExp(
  "(?:^|[;\\r\\n])\\s*var\\s+" + name + "\\s*=\\s*(?:\"([^\"\\r\\n]*)\"|'([^'\\r\\n]*)'|([0-9]+))\\s*;",
  "m",
).exec(body.replace(/^\uFEFF/, ""))?.slice(1).find(value => value !== undefined);
const time = (value: unknown) => /^(20\d{2}),(\d{2}),(\d{2}),(\d{2}),(\d{2}),\d{1,2}$/
  .exec(String(value))?.slice(1).join(",");
function score(value: unknown) {
  const parts = /^(\d{1,2})\s*[-:]\s*(\d{1,2})$/.exec(String(value ?? "").trim());
  return parts ? [Number(parts[1]), Number(parts[2])] : null;
}
const validId = (id: unknown) => /^[1-9]\d{5,9}$/.test(String(id));
const blocked = /取消|延期|推迟|推遲|腰斩|腰斬|中止|作废|作廢|判决|判決/;
const keys = ["source_id", "source_url", "home", "away", "league", "kickoff"];

export function sevenmIdentity(day: string, match: any, row: any) {
  const identity = row.fixture_identity;
  return identity && identity.sale_day === day && /^\d{3}$/.test(String(match.match_no)) &&
    identity.match_no === match.match_no && row.match_no === match.match_no &&
    validId(identity.sevenm_match_id) &&
    !["OFFICIAL_VOID", "OFFICIAL_CANCELLED", "POSTPONED"].includes(match.result_verification?.status) &&
    keys.every(key => (identity[key] ?? null) === (match[key] ?? null));
}

function arrayField(body: string, name: string) {
  const raw = new RegExp("\\bvar\\s+" + name + "\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*;").exec(body)?.[1];
  if (raw === undefined) return [];
  const values = Array.from(raw.matchAll(/\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(-?\d+))\s*(?:,|$)/g),
    match => match[1] ?? match[2] ?? match[3]);
  return values;
}

// The provider serves JavaScript assignments. Read literals only, never execute the response.
export function parseFinished(body: string) {
  const names = ["Start_time_Arr", "Team_A_Arr", "Team_B_Arr", "live_bh_Arr",
    "live_a_Arr", "live_b_Arr", "banc_Arr", "meno_Arr"];
  const arrays = names.map(name => arrayField(body, name));
  if (!arrays[0].length || arrays.some(values => values.length !== arrays[0].length)) throw Error("SEVENM_BAD_FINISHED_FILE");
  return arrays[0].map((_, index) => arrays.map(values => values[index]));
}

export function sevenmResults(enabled = false, fetcher: typeof fetch = fetch) {
  const requests = new Map<string, Promise<string>>();
  let networkRequests = 0;
  let consecutiveFailures = 0;
  let openUntil = 0;
  let probeInFlight = false;
  async function request(url: string) {
    const host = new URL(url).hostname;
    const started = performance.now();
    for (let attempt = 1; attempt <= 2; attempt++) {
      const signal = AbortSignal.timeout(attempt === 1 ? 4500 : 2500);
      let status: number | null = null;
      try {
        networkRequests++;
        const response = await fetcher(url, { signal, redirect: "error" });
        status = response.status;
        if (!response.ok) {
          await response.body?.cancel();
          throw Error("SEVENM_HTTP_" + status);
        }
        const body = await response.text();
        if (/^\s*</.test(body)) throw Error("SEVENM_HTML_RESPONSE");
        if (!/^\s*var\s+/.test(body)) throw Error("SEVENM_INVALID_BODY");
        consecutiveFailures = 0;
        openUntil = 0;
        console.info(JSON.stringify({ event: "sevenm_fetch", host, attempt, status,
          elapsed_ms: Math.round(performance.now() - started) }));
        return body;
      } catch (error) {
        const cause = signal.aborted ? "SEVENM_TIMEOUT" : String(error);
        console.warn(JSON.stringify({ event: "sevenm_fetch", host, attempt, status, cause,
          elapsed_ms: Math.round(performance.now() - started) }));
        if (attempt === 1 && (signal.aborted || error instanceof TypeError ||
            [429, 502, 503, 504].includes(status ?? 0))) continue;
        if (++consecutiveFailures >= 3) openUntil = Date.now() + 60000;
        throw Error(cause);
      }
    }
    throw Error("SEVENM_RETRY_EXHAUSTED");
  }
  function read(url: string) {
    if (!requests.has(url)) {
      if (Date.now() < openUntil || probeInFlight) return Promise.reject(Error("SEVENM_CIRCUIT_OPEN"));
      const probing = openUntil > 0;
      if (probing) probeInFlight = true;
      requests.set(url, request(url).finally(() => {
        if (probing) probeInFlight = false;
      }));
    }
    return requests.get(url)!;
  }
  const finished = new Map<string, Promise<string[][]>>();
  async function resolve(day: string, match: any) {
    if (!enabled) return { result: null, issues: [] };
    const kickoff = String(match.kickoff ?? "");
    const next = Date.parse(day + "T00:00:00Z") + 86400000;
    const kickoffMs = Date.parse(kickoff.replace(" ", "T") + "+08:00");
    if (!/^(20\d{2}-\d{2}-\d{2}) \d{2}:\d{2}$/.test(kickoff) ||
        !Number.isFinite(next) || !/^\d{3}$/.test(String(match.match_no)) ||
        ![day, new Date(next).toISOString().slice(0, 10)].includes(kickoff.slice(0, 10)) ||
        !Number.isFinite(kickoffMs) || Date.now() < kickoffMs + 7200000 ||
        blocked.test(String(match.result_verification?.status ?? "")) ||
        ["OFFICIAL_VOID", "OFFICIAL_CANCELLED", "POSTPONED"].includes(match.result_verification?.status) ||
        !team(match.home) || !team(match.away)) return { result: null, issues: ["SEVENM_INVALID_FIXTURE"] };
    const wantedTime = kickoff.replace(/[- :]/g, ",");
    try {
      const dates = [...new Set([day, kickoff.slice(0, 10)])];
      const feeds = await Promise.allSettled(dates.map(date => {
        if (!finished.has(date)) finished.set(date,
          read("https://px-data.7mdt.com/result_data/" + date + "/index_big.js").then(parseFinished));
        return finished.get(date)!;
      }));
      const rows = feeds.flatMap(feed => feed.status === "fulfilled" ? feed.value : []);
      const candidates = rows.filter(([start, home, away, id]) => time(start) === wantedTime &&
        team(home) === team(match.home) && team(away) === team(match.away) && validId(id));
      const ids = [...new Set(candidates.map(row => row[3]))];
      if (ids.length !== 1) return { result: null, issues: [ids.length ? "SEVENM_AMBIGUOUS_FIXTURE" : "SEVENM_NO_FIXTURE"] };
      const [id] = ids;
      const suffix = id.slice(0, -3) + "/" + id + ".js";
      const outcome = (ft: number[], ht: number[], issues: string[] = []) => ({
        issues, result: { source: SEVENM_SOURCE, qiulaile_id: null, ft: ft.join(":"), ht: ht.join(":"),
          fixture_identity: { sale_day: day, match_no: match.match_no, sevenm_match_id: id,
            ...Object.fromEntries(keys.map(key => [key, match[key] ?? null])) } },
      });
      const [detailResponse, eventResponse] = await Promise.allSettled([
        read("https://data.7mdt.com/goaldata/js/" + suffix),
        read("https://data.7mdt.com/goaldata/jt/" + suffix),
      ]);
      if (detailResponse.status === "rejected" || eventResponse.status === "rejected") {
        const failures = [detailResponse, eventResponse].flatMap(response =>
          response.status === "rejected" ? [String(response.reason).slice(0, 160)] : []);
        // An explicit phase-0 marker in the historical results file identifies 90 minutes.
        // Plain list goals alone have no independent phase or terminal status field.
        const scores = candidates.map(row => {
          const ft = score(/(?:^|,)0\[([\d\s:-]+)\]/.exec(row[7])?.[1]);
          const ht = score(row[6]);
          return !blocked.test(row[7]) && ft && ht && ht.every((goals, i) => goals <= ft[i]) ? { ft, ht } : null;
        });
        const first = scores[0];
        if (scores.every(value => value) && scores.some(value => JSON.stringify(value) !== JSON.stringify(first))) {
          return { result: null, issues: [...failures, "SEVENM_LIST_SCORE_CONFLICT"], deferred: "SCORE_CONFLICT" };
        }
        const detail = detailResponse.status === "fulfilled" ? detailResponse.value : null;
        if (detail && (field(detail, "bh") !== id || field(detail, "st") !== "4" ||
            time(field(detail, "start_time")) !== wantedTime)) {
          return { result: null, issues: [...failures, "SEVENM_DETAIL_NOT_CONFIRMED"] };
        }
        const events = eventResponse.status === "fulfilled" ? eventResponse.value : null;
        if (events && (team(field(events, "d_ta")) !== team(match.home) ||
            team(field(events, "d_tb")) !== team(match.away) || blocked.test(field(events, "d_resume") ?? ""))) {
          return { result: null, issues: [...failures, "SEVENM_EVENT_NOT_CONFIRMED"] };
        }
        const detailHt = detail && score(field(detail, "banc"));
        const event90 = events && score(/90\s*分(?:钟|鐘)?\s*\[([\d\s:-]+)\]/.exec(field(events, "d_resume") ?? "")?.[1]);
        if (first && ((detailHt && detailHt.join(":") !== first.ht.join(":")) ||
            (event90 && event90.join(":") !== first.ft.join(":")))) {
          return { result: null, issues: [...failures, "SEVENM_LIST_SCORE_CONFLICT"], deferred: "SCORE_CONFLICT" };
        }
        if (first && scores.every(value => value)) return outcome(first.ft, first.ht, [...failures, "SEVENM_FINISHED_LIST"]);
        return { result: null, issues: [...failures, "SEVENM_LIST_PHASE_UNCONFIRMED"] };
      }
      const detail = detailResponse.value;
      const events = eventResponse.value;
      if (field(detail, "bh") !== id || time(field(detail, "start_time")) !== wantedTime ||
          team(field(events, "d_ta")) !== team(match.home) || team(field(events, "d_tb")) !== team(match.away)) {
        return { result: null, issues: ["SEVENM_DETAIL_IDENTITY_MISMATCH"] };
      }
      if (field(detail, "st") !== "4" || blocked.test(field(events, "d_resume") ?? "") ||
          candidates.some(row => blocked.test(row[7]))) return { result: null, issues: ["SEVENM_NOT_FINISHED"] };
      const resume = field(events, "d_resume") ?? "";
      const explicit90 = /90\s*分(?:钟|鐘)?\s*\[([\d\s:-]+)\]/.exec(resume)?.[1];
      const special = /加時|加时|120\s*分|点球|點球/.test(resume) ||
        candidates.some(row => /[12]\[\d+\s*[-:]\s*\d+\]/.test(row[7]));
      if (!explicit90 && /杯|盃|淘汰|附加|季后|决赛|決賽|美职业/.test(String(match.league))) {
        const minutes = arrayField(events, "d_tm");
        const goals = arrayField(events, "d_bf");
        const last = goals.filter(value => score(value)).at(-1) || "0-0";
        if (!minutes.length || minutes.length !== goals.length ||
            minutes.some(value => !/^(?:[1-9]?\d|90)\s*(?:\+\s*\d+)?$/.test(value) || Number(value.split("+")[0]) > 90) ||
            score(last)?.join(":") !== score(field(detail, "score"))?.join(":")) {
          return { result: null, issues: ["SEVENM_UNCONFIRMED_CUP_PHASE"] };
        }
      }
      const ft = score(explicit90 ?? (special ? null : field(detail, "score")));
      const ht = score(field(detail, "banc"));
      if (!ft || !ht || ht.some((goals, index) => goals > ft[index])) return { result: null, issues: ["SEVENM_MISSING_90MIN_SCORE"] };
      if (candidates.some(row => {
        const list90 = /(?:^|,)0\[([\d\s:-]+)\]/.exec(row[7])?.[1];
        const listFt = score(list90 ?? (special ? null : row[4] + "-" + row[5]));
        const listHt = score(row[6]);
        return (listFt && listFt.join(":") !== ft.join(":")) || (listHt && listHt.join(":") !== ht.join(":"));
      })) return { result: null, issues: ["SEVENM_SCORE_CONFLICT"], deferred: "SCORE_CONFLICT" };
      return outcome(ft, ht);
    } catch (error) {
      return { result: null, issues: [String(error).slice(0, 160)] };
    }
  }
  return { resolve, get networkRequests() { return networkRequests; } };
}
