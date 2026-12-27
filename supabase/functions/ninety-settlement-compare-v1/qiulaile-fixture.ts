export const QIULAILE_URL = "https://qiulaile.vip/api/matches?matchType=0&mode=full";
const LOTTERY_MIRROR_URL = "https://trade.500.com/jczq/";
const TEAM_ALIASES: Record<string, string> = { "赫塔费": "赫塔菲", "巴萨": "巴塞罗那" };

type FrozenMatch = {
  match_no: string;
  source_id?: string | number | null;
  source_url: string;
  home: string;
  away: string;
  league: string;
  kickoff: string;
};
type QiulaileFixture = {
  id: string | number;
  matchTypeValue: string | number;
  displayNo?: string;
  home: string;
  away: string;
  league: string;
  dayLabel: string;
  kickoff: string;
};

function normalizeLabel(label: string) {
  return String(label ?? "").normalize("NFKC").trim().replace(/\s+/g, " ");
}

function normalizeTeam(label: string, league: string) {
  const normalized = normalizeLabel(label);
  if (league === "葡超" && normalized === "艾华卡") return "阿尔维卡";
  if (league === "英冠" && normalized === "伍尔弗汉普顿") return "狼队";
  return TEAM_ALIASES[normalized] ?? normalized;
}

function normalizeLeague(label: string) {
  const normalized = normalizeLabel(label);
  if (normalized === "澳超") return "澳洲甲";
  return normalized === "意杯" ? "意大利杯" : normalized;
}

export function findQiulaileFixture(day: string, match: FrozenMatch, rows: QiulaileFixture[], mirrorRows: QiulaileFixture[] = []) {
  const no = String(match.match_no);
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(day) || !/^\d{3}$/.test(no)) return null;
  const start = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== day) return null;
  if (match.source_url !== QIULAILE_URL && match.source_url !== LOTTERY_MIRROR_URL) return null;

  const sourceId = String(match.source_id ?? "");
  const exactId = /^[1-9]\d*$/.test(sourceId);
  if (!exactId && sourceId !== "" && sourceId !== "sale-board:" + day + ":" + no) return null;

  const kickoff = /^((?:20)\d{2}-\d{2}-\d{2}) ([01]\d|2[0-3]):[0-5]\d$/.exec(match.kickoff);
  if (!kickoff) return null;
  const nextDay = new Date(start + 86400000).toISOString().slice(0, 10);
  if (!exactId && kickoff[1] !== day && kickoff[1] !== nextDay) return null;

  const displayNo = "周" + "日一二三四五六"[new Date(start).getUTCDay()] + no;
  const inSlot = (row: QiulaileFixture) => {
    if ((row.matchTypeValue !== 0 && row.matchTypeValue !== "0") || !/^[1-9]\d*$/.test(String(row.id))) return false;
    const date = String(row.dayLabel).replace(/\s/g, "").slice(0, 10);
    if (date + " " + row.kickoff !== match.kickoff) return false;
    const sameNumber = normalizeLabel(row.displayNo ?? "").replace(/\s/g, "") === displayNo;
    return exactId ? String(row.id) === sourceId && (match.source_url === QIULAILE_URL || sameNumber) : sameNumber;
  };
  const direct = rows.filter(inSlot);
  const candidates = direct.length ? direct : mirrorRows.filter(inSlot);
  if (candidates.length !== 1) return null;
  const fixture = candidates[0];
  const league = normalizeLeague(match.league);
  const home = normalizeTeam(match.home, league), away = normalizeTeam(match.away, league);
  if (!home || !away || !league ||
      normalizeTeam(fixture.home, league) !== home || normalizeTeam(fixture.away, league) !== away ||
      normalizeLeague(fixture.league) !== league) return null;

  const identity = exactId ? null : {
    sale_day: day,
    match_no: no,
    source_id: match.source_id ?? null,
    source_url: match.source_url,
    home: match.home,
    away: match.away,
    league: match.league,
    kickoff: match.kickoff,
  };
  return { fixture, identity, fromMirror: direct.length === 0 };
}
