-- Widen the existing source identity constraint while keeping a separate 7M proof.
DO $$
DECLARE
  original_check text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid)
  INTO STRICT original_check
  FROM pg_constraint
  WHERE conrelid = 'ninety_core.engine4_settlement_staging'::regclass
    AND conname = 'engine4_verified_source_identity';

  IF strpos(original_check, 'sevenm_verified') = 0 THEN
    ALTER TABLE ninety_core.engine4_settlement_staging
      DROP CONSTRAINT engine4_verified_source_identity;
    EXECUTE format($definition$
      ALTER TABLE ninety_core.engine4_settlement_staging
      ADD CONSTRAINT engine4_verified_source_identity CHECK (
        CASE WHEN source = 'sevenm_verified' THEN
          fotmob_match_id IS NULL AND qiulaile_id IS NULL
          AND COALESCE(fixture_identity->>'sale_day' = sale_day::text, false)
          AND COALESCE(fixture_identity->>'match_no' = match_no, false)
          AND COALESCE(fixture_identity->>'home' <> '', false)
          AND COALESCE(fixture_identity->>'away' <> '', false)
          AND COALESCE(fixture_identity->>'kickoff' <> '', false)
          AND COALESCE(fixture_identity->>'sevenm_match_id' ~ '^[1-9][0-9]{5,9}$', false)
        ELSE (%s) END
      )
    $definition$, original_check);
  END IF;
END
$$;
