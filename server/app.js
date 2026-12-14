const express=require('express'),crypto=require('crypto');
const NAME_RE=/^[\p{L}\p{N} _.\-]{2,16}$/u,ID_RE=/^[A-Za-z0-9-]{8,64}$/,MODES=['solo','nocoin'];
/* Limite físico de pontuação em t segundos (velocidade: 18+0,33t, máx. 44). */
function maxDist(t){const T=78.8;return t<=T?18*t+.165*t*t:18*T+.165*T*T+44*(t-T)}
function maxCoins(t,mode){return mode==='nocoin'?0:Math.ceil(5*(maxDist(t)/16.8+2))}
function maxScore(t,mode){return Math.floor(maxDist(t)/3)+maxCoins(t,mode)*10}
function limiter(max,win){const h=new Map();setInterval(()=>h.clear(),win*5).unref();
 return(req,res,next)=>{const n=Date.now(),a=(h.get(req.ip)||[]).filter(t=>n-t<win);if(a.length>=max)return res.status(429).json({error:'Muitas requisições. Aguarde um pouco.'});a.push(n);h.set(req.ip,a);next()}}
async function init(pool){
 await pool.query('CREATE TABLE IF NOT EXISTS players(player_id TEXT PRIMARY KEY,name TEXT NOT NULL)');
 await pool.query('CREATE TABLE IF NOT EXISTS scores(id SERIAL PRIMARY KEY,player_id TEXT NOT NULL,mode TEXT NOT NULL,score INT NOT NULL,coins INT NOT NULL,secs INT NOT NULL,created_at TIMESTAMPTZ DEFAULT now())');
 await pool.query('CREATE TABLE IF NOT EXISTS bests(player_id TEXT NOT NULL,mode TEXT NOT NULL,score INT NOT NULL,coins INT NOT NULL,updated_at TIMESTAMPTZ DEFAULT now(),PRIMARY KEY(player_id,mode))')}
function createApp(pool,{secret,origin='*'}){
 if(!secret)throw new Error('TOKEN_SECRET obrigatório');
 const app=express(),used=new Map(),allow=origin.split(',').map(s=>s.trim());
 app.set('trust proxy',1);app.disable('x-powered-by');app.use(express.json({limit:'2kb'}));
 app.use((req,res,next)=>{const o=req.headers.origin;if(allow.includes('*')||allow.includes(o)){res.set('Access-Control-Allow-Origin',allow.includes('*')?'*':o);res.set('Vary','Origin');res.set('Access-Control-Allow-Headers','Content-Type');res.set('Access-Control-Allow-Methods','GET,POST,OPTIONS')}
  if(req.method==='OPTIONS')return res.sendStatus(204);next()});
 const sign=p=>crypto.createHmac('sha256',secret).update(p).digest('base64url');
 const mint=o=>{const p=Buffer.from(JSON.stringify(o)).toString('base64url');return p+'.'+sign(p)};
 const verify=t=>{if(typeof t!=='string')return null;const[p,s]=t.split('.');if(!p||!s)return null;const e=sign(p);
  if(s.length!==e.length||!crypto.timingSafeEqual(Buffer.from(s),Buffer.from(e)))return null;try{return JSON.parse(Buffer.from(p,'base64url'))}catch{return null}};
 app.get('/api/health',(q,r)=>r.json({ok:true}));
 app.post('/api/session',limiter(30,60000),(req,res)=>{const m=req.body&&req.body.mode;if(!MODES.includes(m))return res.status(400).json({error:'Modo inválido'});
  res.json({token:mint({m,t0:Date.now(),n:crypto.randomBytes(8).toString('hex')})})});
 app.post('/api/score',limiter(10,60000),async(req,res)=>{try{
  const b=req.body||{},tk=verify(b.token);if(!tk)return res.status(400).json({error:'Sessão inválida'});
  const now=Date.now();for(const[k,v]of used)if(v<now)used.delete(k);
  if(used.has(tk.n))return res.status(400).json({error:'Sessão já utilizada'});
  const name=String(b.name||'').trim().replace(/\s+/g,' ');if(!NAME_RE.test(name))return res.status(400).json({error:'Nome inválido (2 a 16 letras/números)'});
  if(!ID_RE.test(String(b.playerId)))return res.status(400).json({error:'Jogador inválido'});
  const score=b.score,coins=b.coins;if(!Number.isInteger(score)||!Number.isInteger(coins)||score<0||coins<0||score>1e6)return res.status(400).json({error:'Dados inválidos'});
  const secs=(now-tk.t0)/1000;if(secs<2||secs>7200)return res.status(400).json({error:'Sessão expirada'});
  if(coins>maxCoins(secs+2,tk.m)||score>maxScore(secs+2,tk.m)||score<coins*10)return res.status(400).json({error:'Pontuação rejeitada'});
  used.set(tk.n,now+7200000);
  const id=b.playerId,mode=tk.m;
  const p=await pool.query('SELECT 1 FROM players WHERE player_id=$1',[id]);
  if(p.rows.length)await pool.query('UPDATE players SET name=$1 WHERE player_id=$2',[name,id]);else await pool.query('INSERT INTO players(player_id,name) VALUES($1,$2)',[id,name]);
  await pool.query('INSERT INTO scores(player_id,mode,score,coins,secs) VALUES($1,$2,$3,$4,$5)',[id,mode,score,coins,Math.round(secs)]);
  const cur=await pool.query('SELECT score FROM bests WHERE player_id=$1 AND mode=$2',[id,mode]);let newBest=false;
  if(!cur.rows.length){await pool.query('INSERT INTO bests(player_id,mode,score,coins) VALUES($1,$2,$3,$4)',[id,mode,score,coins]);newBest=true}
  else if(score>cur.rows[0].score){await pool.query('UPDATE bests SET score=$1,coins=$2,updated_at=now() WHERE player_id=$3 AND mode=$4',[score,coins,id,mode]);newBest=true}
  res.json({position:await position(pool,id,mode),newBest,mode})}catch(e){console.error(e);res.status(500).json({error:'Erro interno'})}});
 app.get('/api/ranking',limiter(60,60000),async(req,res)=>{try{
  const mode=req.query.mode,id=String(req.query.playerId||'');if(!MODES.includes(mode))return res.status(400).json({error:'Modo inválido'});
  const t=await pool.query('SELECT b.player_id,p.name,b.score,b.coins,b.updated_at FROM bests b JOIN players p ON p.player_id=b.player_id WHERE b.mode=$1 ORDER BY b.score DESC,b.updated_at ASC LIMIT 100',[mode]);
  const top=t.rows.map((r,i)=>({pos:i+1,name:r.name,score:r.score,coins:r.coins,me:r.player_id===id}));
  let me=null,history=[];
  if(ID_RE.test(id)){const m=await pool.query('SELECT p.name,b.score FROM bests b JOIN players p ON p.player_id=b.player_id WHERE b.player_id=$1 AND b.mode=$2',[id,mode]);
   if(m.rows.length)me={name:m.rows[0].name,score:m.rows[0].score,position:await position(pool,id,mode)};
   const h=await pool.query('SELECT score,coins,created_at FROM scores WHERE player_id=$1 AND mode=$2 ORDER BY score DESC LIMIT 10',[id,mode]);
   history=h.rows.map(r=>({score:r.score,coins:r.coins,date:r.created_at}))}
  res.json({mode,top,me,history,updatedAt:new Date().toISOString()})}catch(e){console.error(e);res.status(500).json({error:'Erro interno'})}});
 return app}
async function position(pool,id,mode){const b=await pool.query('SELECT score,updated_at FROM bests WHERE player_id=$1 AND mode=$2',[id,mode]);
 const c=await pool.query('SELECT COUNT(*) AS c FROM bests WHERE mode=$1 AND (score>$2 OR (score=$2 AND updated_at<$3))',[mode,b.rows[0].score,b.rows[0].updated_at]);return parseInt(c.rows[0].c,10)+1}
module.exports={createApp,init,maxScore};
