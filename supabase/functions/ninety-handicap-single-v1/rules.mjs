export const start = Date.parse('2026-12-06T11:00:00Z');
export const datePattern = /^20\d{2}-\d{2}-\d{2}$/;
export const archivePattern = /^(\d{8}T\d{6}Z)(?:-sales-20\d{2}-\d{2}-\d{2})?\.json$/;
export const stamp = value => typeof value === 'string'
  ? Date.parse(value.replace(' ', 'T') + (/(Z|[+-]\d{2}:?\d{2})$/.test(value) ? '' : '+08:00')) : NaN;
export const iso = value => new Date(value).toISOString();
export const archiveTime = value => Date.parse(value.replace(
  /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'));
export const bjtDay = now => iso(now + 28800000).slice(0, 10);

export function prediction(day, match, path, generatedAt) {
  const modules = match.prediction?.modules;
  const cold = modules?.['冷门预警'];
  const groupE = cold?.model === 'E_GROUP_COLD_WARNING_V1_0';
  const market = modules?.['让球'];
  const quote = match.sp_evidence?.rqspf;
  const at = stamp(match.predicted_at), kickoff = stamp(match.kickoff), published = stamp(generatedAt);
  const end = stamp(match.sale_end);
  const h = match.handicap;
  const capture = stamp(market?.quote_captured_at ?? quote?.captured_at);
  if (!datePattern.test(day) || !/^[0-9]{3}$/.test(match.match_no) ||
      !match.source_id || !match.home || !match.away ||
      /PENDING|CONFLICT/i.test(match.identity_status ?? '') ||
      match.handicap_conflict || ![-1,1].includes(h) || market?.handicap !== h ||
      market?.status !== '有数据' || match.data_quality?.rqspf !== true ||
      !quote?.source || /CONFLICT|PENDING/i.test(quote.reason ?? '') ||
      !market.official_sp || !(at >= start && at <= published && published < kickoff) ||
      (Number.isFinite(end) && published > end) || !(capture <= at && at-capture <= 86400000) ||
      (!groupE && cold?.model !== 'HIGH_PRECISION_UPSET_V1_1') ||
      (groupE && (cold.e_group?.candidate !== true || cold.e_group?.veto !== false)) ||
      cold?.status !== 'TRIGGERED' ||
      cold.triggered !== true) return null;
  // A retained market warning can support a later valid first module admission.
  const channels = ['4822','5938'].filter(channel => {
    const trigger = stamp(cold.channel_evidence?.[channel]?.predicted_at);
    return cold.channels?.includes(channel) && trigger < kickoff && trigger <= at;
  });
  const sp = market.official_sp[h === -1 ? '让负' : '让胜'];
  if (!channels.length || typeof sp !== 'number' || !(sp > 1 && sp < 1000) ||
      sp !== match.rqspf?.[h === -1 ? 2 : 0]) return null;
  return {sale_day:day, match_no:match.match_no, source_id:String(match.source_id), home:match.home,
    away:match.away, league:match.league ?? null, kickoff:iso(kickoff), locked_at:iso(at),
    handicap:h, sp, cohort:'prospective', channels,
    evidence:{snapshot:path, published_at:iso(published), quote, quote_captured_at:iso(capture),
      warning:Object.fromEntries(channels.map(channel => [channel,cold.channel_evidence[channel]]))}};
}

export function settlement(row, match) {
  const result = match?.settlement;
  const verified = stamp(result?.verified_at);
  const kickoff = stamp(match?.kickoff);
  if (!match || match.match_no !== row.match_no || match.handicap_conflict ||
      (match.handicap != null && match.handicap !== row.handicap) || match.home !== row.home || match.away !== row.away ||
      String(match.source_id) !== row.source_id || /PENDING|CONFLICT/i.test(match.identity_status ?? '') ||
      match.result_verification?.status !== 'VERIFIED' || result?.scope !== '90min_regular_ft' ||
      !/^\d{1,2}:\d{1,2}$/.test(result.ft) ||
      (result.ht!=null&&(!/^\d{1,2}:\d{1,2}$/.test(result.ht)||
        result.ht.split(':').some((goals, i) => Number(goals) > Number(result.ft.split(':')[i])))) ||
      !(verified > kickoff && verified > stamp(row.kickoff))) return null;
  return {ht:result.ht??null, ft:result.ft, verified_at:iso(verified)};
}
