import { findQiulaileFixture, QIULAILE_URL } from "./qiulaile-fixture.ts";

type BackupResult = { result: any; issues: string[]; deferred?: string };

const SPORTTERY_URL = "https://webapi.sporttery.cn/gateway/jc/football/getMatchResultV1.qry";
const MIRROR_URL = "https://suolunpro.github.io/data/engine4/qiulaile-finished.json";
const score = (value: unknown) => /^\s*(\d{1,2})\s*[:-]\s*(\d{1,2})\s*$/.exec(String(value ?? ""));
const label = (value: unknown) => String(value ?? "").normalize("NFKC").replace(/\s/g, "");
const team = (value: unknown) => label(value).replace(/^赫塔费$/, "赫塔菲");

function scores(ft: string, ht: string) {
  const f = score(ft), h = score(ht);
  if (!f || (String(ht ?? "").trim() !== "" && (!h || +h[1] > +f[1] || +h[2] > +f[2]))) return null;
  return { ft: +f[1] + ":" + +f[2], ht: h ? +h[1] + ":" + +h[2] : null };
}

// Reviewed cross-source evidence for cup fixtures blocked by the league-only rule.
const reviewedCupResults = new Map([
  ["2026-12-09/001/503119696", { ft: "2:1", ht: "1:1", evidence: "https://www.fifa.com/en/tournaments/mens/intercontinentalcup/2026/articles/palmeiras-toluca-highlights-report" }],
  ["2026-12-03/003/503094527", { ft: "2:1", ht: "2:1", evidence: "https://en.wikipedia.org/wiki/2026%E2%80%9327_Coppa_Italia#Round_of_16" }],
  ["2026-12-03/004/503110164", { ft: "5:2", ht: "3:1", evidence: "https://en.wikipedia.org/wiki/2026%E2%80%9327_KNVB_Cup" }],
  ["2026-12-02/007/503110181", { ft: "5:2", ht: "1:0", evidence: "https://datencenter.dfb.de/en/data-center/dfb-pokal/2026-27/round-of-16/2431930" }],
  ["2026-12-01/004/503110182", { ft: "5:2", ht: "2:1", evidence: "https://www.okooo.com/soccer/match/1350522/history/" }],
  ["2026-12-01/007/503094531", { ft: "1:0", ht: "1:0", evidence: "https://www.okooo.com/soccer/match/1348877/history/" }],
]);

// The league confirmed this frozen fixture was rescheduled. Retry after the
// new kickoff plus the normal grace period, keeping its original lottery identity.
const reviewedPostponement = {
  saleDay: "2026-11-27",
  matchNo: "004",
  sourceId: "502996570",
  kickoff: "2026-11-28 03:00",
  retryAt: Date.parse("2026-12-09T03:45:00+08:00"),
  evidence: "https://keukenkampioendivisie.nl/nieuws/afgelaste-wedstrijden-keuken-kampioen-divisie-opnieuw-ingepland",
};

export function qiulaileResult(day: string, match: any, rows: any[], mirror: any[] = []) {
  const matched = findQiulaileFixture(day, match, rows, mirror);
  if (!matched) return null;
  const f = matched.fixture as any;
  const s = /^(\d{1,2}:\d{1,2})(?: \((\d{1,2}:\d{1,2})\))?$/.exec(f.scoreText || "");
  const groupStage = ["亚冠精英", "欧冠杯"].includes(match.league) && /^[A-H]组$/.test(label(f.gameGroupName));
  const regularLeague = !/杯|淘汰|附加|季后|决赛|美职业/.test(match.league) && /联|甲|乙|超|英冠|德丙/.test(match.league);
  if (!s || f.state !== "finished" || f.statusText !== "完" ||
      s[1] !== f.homeScore + ":" + f.awayScore) return null;
  const reviewed = reviewedCupResults.get(day + "/" + match.match_no + "/" + f.id);
  const explicitlyRegular = /^常规时间(\d{1,2}:\d{1,2})(?:[，,]|$)/.exec(String(f.overtimeInfo ?? ""));
  const phaseConfirmed = f.overtimeInfo ? explicitlyRegular?.[1] === s[1] :
    groupStage || regularLeague || (reviewed?.ft === s[1] && reviewed?.ht === s[2]);
  if (!phaseConfirmed) return null;
  const halftime = /^半 (\d{1,2}:\d{1,2})$/.exec(f.halfScoreText ?? "")?.[1];
  const result = scores(s[1], s[2] && s[2] === halftime ? s[2] : "");
  const verifiedScore = result ?? scores(s[1], "");
  if (!verifiedScore) return null;
  return { ...verifiedScore, qiulaile_id: String(f.id), fixture_identity: matched.identity,
    source: matched.identity ? "qiulaile_lottery_identity" : "qiulaile_frozen_fixture",
    transport: matched.fromMirror ? "github_mirror" : "direct",
    ...(reviewed && !f.overtimeInfo ? { corroboration_url: reviewed.evidence } : {}) };
}

export function sportteryResult(day: string, match: any, rows: any[]) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(day) || !/^\d{3}$/.test(match.match_no) ||
      !/^20\d{2}-\d{2}-\d{2} \d{2}:\d{2}$/.test(match.kickoff || "")) return null;
  const date = new Date(day + "T00:00:00Z");
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== day) return null;
  const displayNo = "周" + "日一二三四五六"[date.getUTCDay()] + match.match_no;
  const datePart = match.kickoff.slice(0, 10);
  const next = new Date(+date + 86400000).toISOString().slice(0, 10);
  if (datePart !== day && datePart !== next) return null;
  const candidates = rows.filter(row => label(row.matchNumStr) === displayNo &&
    [row.homeTeam, row.allHomeTeam].some(name => team(name) === team(match.home) && team(name)) &&
    [row.awayTeam, row.allAwayTeam].some(name => team(name) === team(match.away) && team(name)) &&
    String(row.matchDate || "").slice(0, 10) === datePart &&
    (row.matchTime ? String(row.matchTime).slice(0, 5) : String(row.matchDate).slice(11, 16)) === match.kickoff.slice(11));
  if (candidates.length !== 1) return null;
  const [row] = candidates;
  if (String(row.matchResultStatus) !== "2" || !/^[1-9]\d*$/.test(String(row.matchId))) return null;
  const result = scores(row.sectionsNo999, row.sectionsNo1);
  if (!result) return null;
  return { ...result, source: "sporttery_official", qiulaile_id: null,
    fixture_identity: { sale_day: day, match_no: match.match_no, sporttery_match_id: String(row.matchId),
      source_id: match.source_id ?? null, source_url: match.source_url ?? null, home: match.home,
      away: match.away, league: match.league, kickoff: match.kickoff }, transport: "direct" };
}

export function result500(day: string, match: any, html: string) {
  const date = new Date(day + "T00:00:00Z");
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+date) ||
      date.toISOString().slice(0, 10) !== day || !/^\d{3}$/.test(match.match_no) ||
      !/^20\d{2}-\d{2}-\d{2} \d{2}:\d{2}$/.test(match.kickoff || "") ||
      ![day, new Date(+date + 86400000).toISOString().slice(0, 10)].includes(match.kickoff.slice(0, 10)) ||
      !Array.from(html.matchAll(/<input\b[^>]*>/gi)).some(([tag]) =>
        /\bid=["']date["']/i.test(tag) && /\bvalue=["']([^"']+)["']/i.exec(tag)?.[1] === day)) return null;
  const number = "周" + "日一二三四五六"[date.getUTCDay()] + match.match_no;
  const name = (value: unknown) => team(value)
    .replace(/^利勒斯特(?:罗姆|伦)$/, "利勒斯特")
    .replace(/^卡萨比亚$/, "卡萨皮亚")
    .replace(/^柔佛新山$/, "柔佛")
    .replace(/^浦项铁人$/, "浦项制铁")
    .replace(/^(拉查武里|叻武里)$/, "拉查布里府");
  const candidates = Array.from(html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), row =>
    Array.from(row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), cell =>
      cell[1].replace(/<[^>]*>/g, "").replace(/&nbsp;/gi, " ").trim()))
    .filter(cells => label(cells[0]) === number);
  if (candidates.length !== 1) return null;
  const cells = candidates[0];
  if (cells[2] !== match.kickoff.slice(5) || !name(cells[3]) || name(cells[3]) !== name(match.home) ||
      !name(cells[5]) || name(cells[5]) !== name(match.away)) return null;
  const parsed = /^\((\d{1,2}:\d{1,2})\)\s*(\d{1,2}:\d{1,2})$/.exec(cells[6] || "");
  return parsed ? scores(parsed[2], parsed[1]) : null;
}

export function lotterySources(fetcher: typeof fetch = fetch, cachedMirror: any[] = [], currentFeed?: any[], enable500 = false,
    firstBackup?: (day: string, match: any) => Promise<BackupResult>) {
  async function read(url: string, source: string, timeout: number) {
    const response = await fetcher(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw Error(source + "_HTTP_" + response.status);
    return await response.json();
  }

  async function directQiulaile() {
    const deadline = performance.now() + 9000;
    for (let attempt = 1; ; attempt++) {
      const start = performance.now();
      const signal = AbortSignal.timeout(Math.max(1, Math.floor(deadline - start)));
      let status: number | null = null;
      let phase = "headers";
      try {
        const response = await fetcher(QIULAILE_URL, {
          headers: { accept: "application/json" }, signal,
        });
        status = response.status;
        if (!response.ok) {
          await response.body?.cancel();
          throw Error("QIULAILE_DIRECT_HTTP_" + status);
        }
        phase = "body";
        const data = await response.json();
        phase = "validation";
        if (!Array.isArray(data?.matches)) throw Error("QIULAILE_DIRECT_BAD_FEED");
        console.info(JSON.stringify({ event: "qiulaile_direct", attempt, status,
          elapsed_ms: Math.round(performance.now() - start), rows: data.matches.length }));
        return data.matches;
      } catch (error) {
        const cause = signal.aborted ? "TIMEOUT" : error instanceof TypeError ? "NETWORK" :
          (error instanceof Error && error.message.startsWith("QIULAILE_DIRECT_"))
            ? error.message.slice("QIULAILE_DIRECT_".length) : "INVALID_RESPONSE";
        console.warn(JSON.stringify({ event: "qiulaile_direct", attempt, status, phase, cause,
          elapsed_ms: Math.round(performance.now() - start) }));
        if (attempt !== 1 || !["NETWORK", "HTTP_502", "HTTP_503", "HTTP_504"].includes(cause) ||
            deadline - performance.now() < 2000) throw Error("QIULAILE_DIRECT_" + cause);
        await new Promise(resolve => setTimeout(resolve, 500 + Math.floor(Math.random() * 250)));
      }
    }
  }

  const qiulaileMirror = () => read(MIRROR_URL, "QIULAILE_MIRROR", 5000).then(data => {
    if (!Array.isArray(data?.matches)) throw Error("QIULAILE_MIRROR_BAD_FEED");
    return data.matches;
  });
  let direct = currentFeed === undefined ? undefined : Promise.resolve(currentFeed);
  let mirror: Promise<any[]> | undefined;
  const draws500 = new Map<string, Promise<string>>();
  async function read500(day: string) {
    const url = "https://open.500.com/iframe/kaijiang/jczq.php?d=" + encodeURIComponent(day);
    const response = await fetcher(url, { headers: { accept: "text/html" },
      signal: AbortSignal.timeout(5000), redirect: "error" });
    if (!response.ok) throw Error("LOTTERY500_HTTP_" + response.status);
    const bytes = await response.arrayBuffer();
    return new TextDecoder("gb18030").decode(bytes);
  }
  const official = new Map<string, Promise<any[]>>();
  return async (day: string, match: any, qiulaileOnly = false) => {
    const issues: string[] = [];
    const postponed = reviewedPostponement;
    if (day === postponed.saleDay && match.match_no === postponed.matchNo &&
        String(match.source_id) === postponed.sourceId && match.kickoff === postponed.kickoff &&
        match.home === "芬洛" && match.away === "瓦尔韦克" && Date.now() < postponed.retryAt) {
      return { result: null, issues: ["LEAGUE_POSTPONEMENT: " + postponed.evidence], deferred: "POSTPONED" };
    }
    const safe = (request: Promise<any[]>) => request.catch(error => {
      issues.push(String(error?.message || error).slice(0, 160));
      return [];
    });
    const rows = await safe(direct ??= directQiulaile());
    let copies: any[] = [];
    let result = qiulaileResult(day, match, rows);
    if (result && cachedMirror.length) {
      const retained = qiulaileResult(day, match, [], cachedMirror);
      if (retained && retained.ft !== result.ft) {
        return { result: null, issues: ["QIULAILE_MIRROR_SCORE_CONFLICT"], deferred: "SCORE_CONFLICT" };
      }
      if (retained?.ht != null && result.ht != null && retained.ht !== result.ht) {
        issues.push("QIULAILE_MIRROR_HALFTIME_CONFLICT");
        result = {...result, ht:null};
      }
    }
    if (!result) {
      copies = cachedMirror.length ? cachedMirror : await safe(mirror ??= qiulaileMirror());
      result = qiulaileResult(day, match, rows, copies);
    }
    if (result) return { result, issues };
    const matched = findQiulaileFixture(day, match, rows, copies);
    const fixture = matched?.fixture as any;
    const mirrorAge = Date.now() - Date.parse(fixture?.postponement_observed_at ?? "");
    if (fixture && /^(推迟|延期)$/.test(label(fixture.statusText)) &&
        (!matched?.fromMirror || (mirrorAge >= 0 && mirrorAge < 75 * 60000))) {
      return { result: null, issues, deferred: "POSTPONED" };
    }
    if (fixture && !matched?.fromMirror && /取消|作废|腰斩|中止/.test(label(fixture.statusText))) {
      return { result: null, issues, deferred: "OFFICIAL_CANCELLED" };
    }
    if (!firstBackup && fixture && !matched?.fromMirror && fixture.state && fixture.state !== "finished") {
      return { result: null, issues, deferred: "QIULAILE_NOT_FINISHED" };
    }
    issues.push("QIULAILE_UNCONFIRMED");
    if (qiulaileOnly) return { result: null, issues };
    const backup = await firstBackup?.(day, match);
    if (backup) issues.push(...backup.issues);
    if (backup?.deferred) return { result: null, issues, deferred: backup.deferred };
    const outcome500 = enable500 ? (async () => {
      try {
        if (!draws500.has(day)) draws500.set(day, read500(day));
        return result500(day, match, await draws500.get(day)!);
      } catch (error) {
        issues.push("LOTTERY500_FETCH_FAILED: " + String(error).slice(0, 100));
        return null;
      }
    })() : Promise.resolve(null);
    if (!official.has(day)) {
      const next = new Date(Date.parse(day + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
      const query = new URLSearchParams({ matchPage: "1", matchBeginDate: day, matchEndDate: next,
        leagueId: "", pageSize: "200", pageNo: "1", isFix: "0", pcOrWap: "1" });
      official.set(day, read(SPORTTERY_URL + "?" + query, "SPORTTERY", 7000).then(data => {
        if (String(data.errorCode) !== "0" || !Array.isArray(data.value?.matchResult)) throw Error("SPORTTERY_BAD_FEED");
        return data.value.matchResult;
      }));
    }
    const [officialRows, candidate500] = await Promise.all([safe(official.get(day)!.catch(error => { if (error instanceof Error && error.message.startsWith("SPORTTERY_")) throw error;
      throw Error("SPORTTERY_FETCH_FAILED: " + String(error)); })), outcome500]);
    const officialResult = sportteryResult(day, match, officialRows);
    if (candidate500 && officialResult) {
      if (candidate500.ft !== officialResult.ft) {
        issues.push("LOTTERY500_SPORTTERY_CONFLICT");
        return { result: null, issues, deferred: "SCORE_CONFLICT" };
      }
      if (candidate500.ht != null && officialResult.ht != null && candidate500.ht !== officialResult.ht) {
        issues.push("LOTTERY500_SPORTTERY_HALFTIME_CONFLICT");
        officialResult.ht = null;
      }
      console.info(JSON.stringify({ event: "lottery500_confirmed", sale_day: day, match_no: match.match_no }));
    }
    if (!officialResult) issues.push("SPORTTERY_UNCONFIRMED");
    if (backup?.result) {
      const observed = [officialResult, candidate500].filter(Boolean);
      if (observed.some(row => row!.ft !== backup.result.ft)) {
        issues.push("SEVENM_SECOND_SOURCE_SCORE_CONFLICT");
        return { result: null, issues, deferred: "SCORE_CONFLICT" };
      }
      const halfConflict = issues.includes("LOTTERY500_SPORTTERY_HALFTIME_CONFLICT") ||
        observed.some(row => row!.ht != null && backup.result.ht != null && row!.ht !== backup.result.ht);
      if (halfConflict) issues.push("SEVENM_SECOND_SOURCE_HALFTIME_CONFLICT");
      return { result: halfConflict ? {...backup.result, ht:null} : backup.result, issues };
    }
    return { result: officialResult, issues };
  };
}

