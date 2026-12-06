select cron.unschedule(jobid)
from cron.job
where jobname = 'engine4-handicap-single-v1';
