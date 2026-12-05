type Fetcher = typeof fetch;
type Score = [number, number];
const origin = 'https://www.fotmob.com';
const known: Record<number, string> = {
  5803685: '/matches/fc-tokyo-vs-kawasaki-frontale/y3wag',
  6545818: '/matches/bayer-leverkusen-vs-rb-leipzig/803a6n9',
};
const validId = (id: unknown) => Number.isSafeInteger(Number(id)) && Number(id) > 0;
const nearby = 24 * 3600000;
const verificationDelay = 120 * 60000;
const leagueIds: Record<string, number> = {英超: 47, 英冠: 48, 西甲: 87, 德甲: 54, 意甲: 55, 法甲: 53};
const timeMatch = (time: string, utc: number) => Math.abs(Date.parse(time) - utc) <= 600000;

function score(home: unknown, away: unknown): Score {
  if (![home, away].every(value => /^\d+$/.test(String(value)))) throw Error('BAD_SCORE');
  return [Number(home), Number(away)];
}
export function readScore(detail: any, id: number, home: number, away: number, utc: number) {
  const g = detail.general, h = detail.header, s = h.status;
  if (Number(g.matchId) !== id || Number(g.homeTeam.id) !== home ||
      Number(g.awayTeam.id) !== away || Number(h.teams?.[0]?.id) !== home ||
      Number(h.teams?.[1]?.id) !== away || !timeMatch(g.matchTimeUTCDate, utc))
    throw Error('IDENTITY_MISMATCH');
  const reason = s.reason?.short;
  if (s.finished !== true || s.cancelled || s.awarded || !['FT','AET','AP','PEN','Pen'].includes(reason))
    throw Error('NOT_FINAL');
  const events = detail.content?.matchFacts?.events?.events ?? [];
  const phases = (labels: string[]) => events.filter((e: any) =>
    e.type === 'Half' && labels.includes(e.halfStrShort));
  const phase = (labels: string[]) => {
    const rows = phases(labels);
    if (rows.length !== 1) throw Error('PERIOD_UNVERIFIED');
    return score(rows[0].homeScore, rows[0].awayScore);
  };
  const headline = /^\s*(\d+)\s*[-:]\s*(\d+)\s*$/.exec(s.scoreStr ?? '');
  if (!headline) throw Error('BAD_HEADLINE');
  const display = score(headline[1], headline[2]);
  if (display.join(':') !== score(h.teams[0].score, h.teams[1].score).join(':'))
    throw Error('SCORE_CONFLICT');
  const ht = phase(['HT']);
  const ft = reason === 'FT' && !phases(['FT']).length ? display : phase(['FT']);
  const aet = reason === 'AET' || phases(['AET']).length ? phase(['AET']) : null;
  const penalties = ['AP','PEN','Pen'].includes(reason) ? phase(['AP','PEN','Pen']) : null;
  if (ht.some((v,i) => v > ft[i] || (aet !== null && ft[i] > aet[i])) ||
      (reason === 'FT' && (aet !== null || ft.some((v,i) => v !== display[i]))) ||
      (reason === 'AET' && aet!.some((v,i) => v !== display[i])) ||
      (penalties && (penalties[0] === penalties[1] || (aet ?? ft)[0] !== (aet ?? ft)[1])))
    throw Error('SCORE_CONFLICT');
  return {ht:ht.join(':'), ft:ft.join(':'), aet:aet?.join(':') ?? null,
    penalties:penalties?.join(':') ?? null};
}

export function fotmobPublic(enabled: boolean, fetcher: Fetcher = fetch) {
  let requests = 0, hits = 0;
  const cache = new Map<string, Promise<any>>();
  function page(path: string) {
    const url = new URL(path, origin);
    if (url.origin !== origin || !/^\/(teams|matches|match)\//.test(url.pathname))
      throw Error('UNEXPECTED_PAGE_URL');
    const key = url.href;
    const hit = cache.get(key);
    if (hit) { hits++; return hit; }
    if (requests >= 10) throw Error('REQUEST_BUDGET');
    requests++;
    const p = (async () => {
      const signal = AbortSignal.timeout(8000);
      let response = await fetcher(url, {signal,redirect:'manual'});
      if (response.status >= 300 && response.status < 400) {
        const target = new URL(response.headers.get('location') ?? '',url);
        await response.body?.cancel();
        if (target.origin !== origin || !/^\/(teams|matches|match)\//.test(target.pathname))
          throw Error('UNEXPECTED_REDIRECT');
        response = await fetcher(target, {signal,redirect:'manual'});
      }
      if (!response.ok || !response.body) throw Error('HTTP_'+response.status);
      const reader=response.body.getReader(), decoder=new TextDecoder();
      let size=0, html='';
      while (true) {
        const {value,done}=await reader.read(); if(done)break;
        size+=value.length;
        if(size>3000000){await reader.cancel();throw Error('PAGE_LIMIT');}
        html+=decoder.decode(value,{stream:true});
      }
      const script=(html+decoder.decode()).match(/<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
      if (!script) throw Error('NEXT_DATA_MISSING');
      return JSON.parse(script[1]).props.pageProps;
    })();
    cache.set(key,p);
    return p;
  }
  return {
    get requests(){return requests;}, get hits(){return hits;},
    async resolve(m: any, aliasId: (name: string, league: string) => number | null, now = Date.now()) {
      if (!enabled) return {result:null,issue:'DISABLED'};
      let timing: { original_kickoff: string; actual_kickoff: string | null; postponement_status: string; fotmob_match_id: number; fotmob_home_team_id: number; fotmob_away_team_id: number; fotmob_league_id: number } | undefined;
      try {
        const home=Number(m.fotmob_home_team_id || aliasId(m.home,m.league));
        const away=Number(m.fotmob_away_team_id || aliasId(m.away,m.league));
        const kickoff=Date.parse(String(m.kickoff).replace(' ','T')+'+08:00');
        if(!validId(home)||!validId(away)||!Number.isFinite(kickoff)) throw Error('IDENTITY_MISSING');
        const league = Number(m.fotmob_league_id || leagueIds[m.league]);
        let id=Number(m.fotmob_match_id), path: string | undefined;
        const bound=validId(id);
        if(!bound){
          const team=await page('/teams/'+home+'/fixtures');
          const rows=team.fallback?.['team-'+home] ?? team;
          const candidates=new Map<number,{path?: string; time: number}>();
          for(const f of rows.fixtures?.allFixtures?.fixtures ?? []){
            if(!validId(f.id)||Number(f.home?.id)!==home||Number(f.away?.id)!==away) continue;
            const time=Date.parse(f.status?.utcTime);
            if(!Number.isFinite(time)||Math.abs(time-kickoff)>nearby) continue;
            const listedLeague=Number(f.leagueId ?? f.tournament?.leagueId ?? f.tournamentId);
            if(validId(league)&&validId(listedLeague)&&listedLeague!==league) continue;
            if(!validId(league)&&!timeMatch(f.status?.utcTime,kickoff)) continue;
            candidates.set(Number(f.id), {time,path:typeof f.pageUrl==='string'?f.pageUrl:undefined});
          }
          if(candidates.size!==1)throw Error(candidates.size?'FIXTURE_AMBIGUOUS':'FIXTURE_MISSING');
          const [[candidate, row]]=[...candidates];
          id=candidate;
          path=row.path;
        }
        const resolvedPath=known[id] ?? path ?? '/match/'+id;
        const detail=await page(resolvedPath);
        const g=detail.general, status=detail.header?.status;
        const actual=Date.parse(g?.matchTimeUTCDate);
        const actualLeague=Number(g?.leagueId);
        if(Number(g?.matchId)!==id||Number(g?.homeTeam?.id)!==home||Number(g?.awayTeam?.id)!==away||
          Number(detail.header?.teams?.[0]?.id)!==home||Number(detail.header?.teams?.[1]?.id)!==away||
          !Number.isFinite(actual)||(validId(league)&&actualLeague!==league)||
          (!timeMatch(g?.matchTimeUTCDate,kickoff)&&(!validId(league)||(!bound&&Math.abs(actual-kickoff)>nearby))))
          throw Error('IDENTITY_MISMATCH');
        const cancelled=status?.cancelled===true||['CANC','CAN'].includes(status?.reason?.short);
        const postponed=['PP','POSTP','POSTPONED'].includes(status?.reason?.short);
        timing={fotmob_match_id:id,fotmob_home_team_id:home,fotmob_away_team_id:away,fotmob_league_id:actualLeague,original_kickoff:new Date(kickoff).toISOString(),
          actual_kickoff:cancelled||postponed||(!status?.started&&!status?.finished)?null:new Date(actual).toISOString(),
          postponement_status:cancelled?'CANCELLED':postponed?'POSTPONED':actual!==kickoff?'RESCHEDULED':'AS_SCHEDULED'};
        if(cancelled||postponed||now<actual+verificationDelay)
          return {result:null,issue:cancelled?'SOURCE_CANCELLED':postponed?'SOURCE_POSTPONED':'NOT_DUE',timing};
        const phases=readScore(detail,id,home,away,actual);
        return {result:{fotmob_match_id:id,ht:phases.ht,ft:phases.ft,
          fixture_identity:{verification_method:'fotmob_public_pages',source_url:new URL(resolvedPath,origin).href,
            ...timing,aet:phases.aet,penalties:phases.penalties}}};
      } catch(error) { return {result:null,issue:String(error).slice(0,140),timing}; }
    },
  };
}
