const {Pool}=require('pg'),{createApp,init}=require('./app');
const {DATABASE_URL,TOKEN_SECRET,ALLOWED_ORIGIN,PGSSL,PORT=3000}=process.env;
if(!DATABASE_URL||!TOKEN_SECRET){console.error('Defina DATABASE_URL e TOKEN_SECRET nas variáveis de ambiente.');process.exit(1)}
const pool=new Pool({connectionString:DATABASE_URL,ssl:PGSSL==='false'?false:{rejectUnauthorized:false}});
init(pool).then(()=>createApp(pool,{secret:TOKEN_SECRET,origin:ALLOWED_ORIGIN||'*'}).listen(PORT,()=>console.log('EAGLE SURF API na porta '+PORT))).catch(e=>{console.error(e);process.exit(1)});
