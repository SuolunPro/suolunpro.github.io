const BASE = "https://api.lazq.com/MobileFoot/";
const DAY_MS = 86400000;
const TIMEOUT_MS = 4000;
const BREAK_MS = 600000;
const weekday = "日一二三四五六";
const id = (value) => /^[a-f0-9]{32}$/i.test(value ?? "");
const goals = (value) => /^(0|[1-9][0-9]?)$/.test(String(value ?? ""));
// Reviewed kickoff correction, bound to the frozen fixture and the trusted provider ID.
const reviewedKickoffs = new Map([
  ["2026-12-10/008/503073741/6c96a30203a310cd9eb560b494815d45", {
    original: Date.parse("2026-12-11T04:00:00+08:00"),
    actual: Date.parse("2026-12-11T04:15:00+08:00"),
    evidence: "https://www.theguardian.com/football/live/2026/dec/10/milan-sunderland-bournemouth-viktoria-plzen-europa-league-live",
  }],
]);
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

export function trustedLazqIdentity(day, match, mapping) {
  const expected = mapping?.engine4_evidence;
  const source = mapping?.lazq_evidence;
  const start = dayStart(day);
  const kickoff = Date.parse(String(match.kickoff).replace(" ", "T") + ":00+08:00");
  const number = "周" + weekday[new Date(start + 28800000).getUTCDay()] + match.match_no;
  const verifiedAt = Date.parse(mapping?.verified_at ?? "");
  if (!expected || !source || mapping.sale_day !== day ||
      mapping.match_no !== String(match.match_no) || mapping.source_id !== String(match.source_id) ||
      expected.sale_day !== day || expected.match_no !== String(match.match_no) ||
      String(expected.source_id) !== String(match.source_id) ||
      expected.kickoff !== match.kickoff || expected.league !== match.league ||
      !Number.isFinite(kickoff) || !Number.isFinite(verifiedAt) || verifiedAt >= kickoff ||
      !id(mapping.game_id) || mapping.game_id !== source.gameId ||
      !id(source.homeTeamId) || !id(source.awayTeamId) ||
      source.homeTeamId.toLowerCase() === source.awayTeamId.toLowerCase() ||
      source.jinCai !== 1 || source.matchNumStr !== number ||
      Number(source.matchTime) * 1000 !== kickoff) return null;

  const competition = source.competitionName ?? source.sclassName;
  if (typeof competition !== "string" || !competition.trim()) return null;
  return {gameId: mapping.game_id, homeTeamId: source.homeTeamId,
    awayTeamId: source.awayTeamId, competition, verifiedAt: mapping.verified_at};
}

export function canTryLazq(result, issues, deferred) {
  return !result && (!deferred || deferred === "SOURCE_UNAVAILABLE" || deferred === "SOURCE_TIMEOUT") &&
    !issues?.some(issue => /CONFLICT|CANCELLED|POSTPONED/.test(issue));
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
    return async function resolve(day, match, mapping) {
      if (!enabled) return {status:"DISABLED"};
      const start = dayStart(day);
      const kickoff = Date.parse(String(match.kickoff).replace(" ", "T") + ":00+08:00");
      if (!Number.isFinite(start) || !Number.isFinite(kickoff) ||
          !/^\d{3}$/.test(String(match.match_no)) || !match.source_id ||
          !match.home || !match.away || !match.league) return {status:"BAD_FIXTURE"};
      const number = "周" + weekday[new Date(start + 28800000).getUTCDay()] + match.match_no;
      const identity = mapping ? trustedLazqIdentity(day, match, mapping) : null;
      if (mapping && !identity) return {status:"TRUSTED_IDENTITY_MISMATCH"};
      const correction = identity && reviewedKickoffs.get(day + "/" + match.match_no + "/" +
        match.source_id + "/" + identity.gameId);
      const actualKickoff = correction?.original === kickoff ? correction.actual : kickoff;
      if (actualKickoff !== kickoff && Date.now() < actualKickoff + 7200000) {
        return {status:"NOT_DUE"};
      }
      for (const time of [start, start + DAY_MS, start - DAY_MS]) {
        let data;
        try { data = await load(time); } catch (error) {
          return {status:"SOURCE_UNAVAILABLE", http:error.status ?? null, detail:error.name === "TimeoutError" ? "TIMEOUT" : error.message};
        }
        const candidates = data.rows.filter((row) => identity
          ? row.gameId === identity.gameId || (row.matchNumStr === number && row.jinCai === 1 &&
            [kickoff, actualKickoff].includes(Number(row.matchTime) * 1000))
          : row.matchNumStr === number && row.jinCai === 1);
        if (!candidates.length) continue;
        if (candidates.length !== 1) return {status:"AMBIGUOUS_FIXTURE"};
        const row = candidates[0];
        if (!id(row.gameId) || !id(row.homeTeamId) || !id(row.awayTeamId) || row.homeTeamId.toLowerCase() === row.awayTeamId.toLowerCase() ||
            row.matchNumStr !== number || row.jinCai !== 1 ||
            Number(row.matchTime) * 1000 !== actualKickoff ||
            (identity
              ? row.gameId !== identity.gameId || row.homeTeamId !== identity.homeTeamId ||
                row.awayTeamId !== identity.awayTeamId || row.sclassName !== identity.competition
              : row.sclassName !== match.league || row.homeTeam !== match.home || row.awayTeam !== match.away) ||
            [["lazq_game_id","gameId"],["lazq_home_team_id","homeTeamId"],["lazq_away_team_id","awayTeamId"]]
              .some(([key, field]) => match[key] != null && match[key] !== row[field])) return {status:"IDENTITY_MISMATCH"};
        if (row.state !== -1) return {status:"NOT_FINISHED"};
        if (!goals(row.homeScore) || !goals(row.awayScore)) return {status:"BAD_SCORE"};
        const ht = goals(row.homeHalfScore) && goals(row.awayHalfScore) &&
          Number(row.homeHalfScore) <= Number(row.homeScore) && Number(row.awayHalfScore) <= Number(row.awayScore)
          ? row.homeHalfScore + ":" + row.awayHalfScore : null;
        return {status:"RESULT_OBSERVED", ft:row.homeScore + ":" + row.awayScore, ht,
          observed_at:new Date().toISOString(), lookup_date:new Date(time + 28800000).toISOString().slice(0,10),
          game_id:row.gameId, home_team_id:row.homeTeamId, away_team_id:row.awayTeamId,
          mapping_verified_at:identity?.verifiedAt ?? null,
          ...(actualKickoff !== kickoff ? {actual_kickoff:new Date(actualKickoff).toISOString(),
            kickoff_evidence:correction.evidence} : {})};
      }
      return {status:"FIXTURE_MISSING"};
    };
  }
  return {probe, batch};
}
