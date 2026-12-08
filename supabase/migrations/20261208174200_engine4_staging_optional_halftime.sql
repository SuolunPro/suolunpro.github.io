-- A verified 90-minute result can be published while halftime is unresolved.
alter table ninety_core.engine4_settlement_staging alter column ht drop not null;
