alter table ninety_core.engine4_handicap_single_v1
  add column ht text check (ht is null or (ft is not null and ht ~ '^[0-9]{1,2}:[0-9]{1,2}$'));
