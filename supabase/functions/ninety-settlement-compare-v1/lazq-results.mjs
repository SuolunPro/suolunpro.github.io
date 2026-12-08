const BASE = "https://api.lazq.com/MobileFoot/";
const DAY_MS = 86400000;
const TIMEOUT_MS = 12000;
const BREAK_MS = 600000;
const weekday = "日一二三四五六";
const id = (value) => /^[a-f0-9]{32}$/i.test(value ?? "");
const goals = (value) => /^(0|[1-9][0-9]?)$/.test(String(value ?? ""));
const dayStart = (day) => Date.parse(day + "T00:00:00+08:00");

async function requestRows(fetcher, name, time) {
  const url = BASE + name + (time == null ? "" : "?date=" + time / 1000);
  const response = await fetcher(url, {signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error"});
  if (!response.ok) throw Object.assign(Error("HTTP_ERROR"), {status: response.status});
  const body = await response.json();
  const {field, game} = body?.data ?? {};
  if (body.status !== 0 || !Array.isArray(field) || !Array.isArray(game) ||
      new Set(field).size !== field.length || !["gameId","state","homeScore","awayScore"].every((key) => field.includes(key))) {
    throw Error("BAD_RESPONSE");
  }
  return {http: response.status, rows: game.map((row) =>
    Object.fromEntries(field.map((key, i) => [key, row[i]])))};
}

export function lazqResults(enabled, fetcher = fetch) {
  let blockedUntil = 0;
  async function probe(day) {
    const reports = await Promise.all(["dateGame","gameNow"].map(async (endpoint) => {
      const started = performance.now();
      try {
        const data = await requestRows(fetcher, endpoint, endpoint === "dateGame" ? dayStart(day) : undefined);
        return {endpoint, http: data.http, rows: data.rows.length, elapsed_ms: Math.round(performance.now() - started)};
      } catch (error) {
        return {endpoint, http: error.status ?? null, error: error.name === "TimeoutError" ? "TIMEOUT" : error.message,
          elapsed_ms: Math.round(performance.now() - started)};
      }
    }));
    return {enabled, reports};
  }

  function batch() {
    const requests = new Map();
    function load(time) {
      if (!requests.has(time)) {
        if (Date.now() < blockedUntil) return Promise.reject(Error("CIRCUIT_OPEN"));
        requests.set(time, requestRows(fetcher, "dateGame", time).catch((error) => {
          blockedUntil = Date.now() + BREAK_MS;
          throw error;
        }));
      }
      return requests.get(time);
    }
    return async function resolve(day, match) {
      if (!enabled) return {status:"DISABLED"};
      const start = dayStart(day);
      const kickoff = Date.parse(String(match.kickoff).replace(" ", "T") + ":00+08:00");
      if (!Number.isFinite(start) || !Number.isFinite(kickoff) ||
          !/^\d{3}$/.test(String(match.match_no)) || !match.source_id ||
          !match.home || !match.away || !match.league) return {status:"BAD_FIXTURE"};
      const number = "周" + weekday[new Date(start + 28800000).getUTCDay()] + match.match_no;
      for (const time of [start, start - DAY_MS, start + DAY_MS]) {
        let data;
        try { data = await load(time); } catch (error) {
          return {status:"SOURCE_UNAVAILABLE", http:error.status ?? null, detail:error.name === "TimeoutError" ? "TIMEOUT" : error.message};
        }
        const candidates = data.rows.filter((row) => row.matchNumStr === number && row.jinCai === 1);
        if (!candidates.length) continue;
        if (candidates.length !== 1) return {status:"AMBIGUOUS_FIXTURE"};
        const row = candidates[0];
        if (!id(row.gameId) || !id(row.homeTeamId) || !id(row.awayTeamId) || row.homeTeamId.toLowerCase() === row.awayTeamId.toLowerCase() ||
            row.sclassName !== match.league || row.homeTeam !== match.home || row.awayTeam !== match.away ||
            Number(row.matchTime) * 1000 !== kickoff ||
            [["lazq_game_id","gameId"],["lazq_home_team_id","homeTeamId"],["lazq_away_team_id","awayTeamId"]]
              .some(([key, field]) => match[key] != null && match[key] !== row[field])) return {status:"IDENTITY_MISMATCH"};
        if (row.state !== -1) return {status:"NOT_FINISHED"};
        if (!goals(row.homeScore) || !goals(row.awayScore)) return {status:"BAD_SCORE"};
        const ht = goals(row.homeHalfScore) && goals(row.awayHalfScore) &&
          Number(row.homeHalfScore) <= Number(row.homeScore) && Number(row.awayHalfScore) <= Number(row.awayScore)
          ? row.homeHalfScore + ":" + row.awayHalfScore : null;
        return {status:"RESULT_OBSERVED", ft:row.homeScore + ":" + row.awayScore, ht,
          observed_at:new Date().toISOString(), lookup_date:new Date(time + 28800000).toISOString().slice(0,10),
          game_id:row.gameId, home_team_id:row.homeTeamId, away_team_id:row.awayTeamId};
      }
      return {status:"FIXTURE_MISSING"};
    };
  }
  return {probe, batch};
}
