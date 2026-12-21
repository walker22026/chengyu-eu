import {resolve,dirname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdirSync} from 'node:fs';
import {gameServer} from './server.mjs';

const directory=dirname(fileURLToPath(import.meta.url));
const file=resolve(process.env.QILU_DB||resolve(directory,'data/site.sqlite'));
const root=resolve(directory,'../..');
if(['public','static'].some(path=>file.startsWith(resolve(root,path)+sep)))throw new Error('请将数据库放在网站静态目录之外');
const port=Number(process.env.PORT||17869);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('端口配置无效');
mkdirSync(dirname(file),{recursive:true});
const app=gameServer({file,origin:process.env.QILU_SITE_ORIGIN||'https://chengyu.eu',proxyKey:process.env.QILU_PROXY_KEY});
app.server.listen(port,'127.0.0.1',()=>console.log('齐鲁掼蛋后端已就绪，监听本机端口 '+port));
for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>app.close().catch(err=>{console.error(err.code);process.exitCode=1}));
