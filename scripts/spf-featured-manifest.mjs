import {execFileSync} from 'node:child_process';
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'});
const recent=new Date(Date.now()-3*86400000).toISOString();
const raw=git('log','--since='+recent,'--diff-filter=A','--format=@%H %cI','--name-only','HEAD','--','data/engine4/history');
const entries=new Map();
let revision,git_at;
for(const line of raw.split('\n')){
  if(line.startsWith('@'))[revision,git_at]=line.slice(1).split(' ');
  else if(/^data\/engine4\/history\/\d{8}T\d{6}Z(?:-sales-20\d{2}-\d{2}-\d{2})?\.json$/.test(line)){
    const old=entries.get(line);
    if(!old||Date.parse(git_at)<Date.parse(old.git_at))entries.set(line,{revision,git_at,path:line});
  }
}
if(entries.size>180)throw Error('History exceeds bounded sync batch');
process.stdout.write(JSON.stringify({manifest:[...entries.values()]}));
