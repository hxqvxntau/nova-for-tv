// Evaluate JavaScript in NOVA's WebView on a connected device (debug builds).
//   node scripts/tv-eval.mjs "document.activeElement.outerHTML"
// Pass --target=player to evaluate in the first non-app page (player tab).
import { execFileSync } from 'node:child_process';

const adb = process.env.ADB || `${process.env.LOCALAPPDATA}/Android/Sdk/platform-tools/adb`;
const args = process.argv.slice(2);
const target = (args.find(a => a.startsWith('--target=')) || '--target=app').slice(9);
const expression = args.filter(a => !a.startsWith('--target=')).join(' ');

const pid = execFileSync(adb, ['shell', 'pidof', 'io.github.novatv']).toString().trim();
if (!pid) throw new Error('NOVA is not running');
execFileSync(adb, ['forward', 'tcp:9333', `localabstract:webview_devtools_remote_${pid}`]);
const pages = await (await fetch('http://127.0.0.1:9333/json')).json();
const page = target === 'app'
  ? pages.find(p => p.url.includes('appassets.androidplatform.net'))
  : pages.find(p => p.type === 'page' && !p.url.includes('appassets.androidplatform.net'));
if (!page) throw new Error('Page not found: ' + pages.map(p => p.url).join(', '));
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
const reply = await new Promise(resolve => socket.addEventListener('message', event => resolve(JSON.parse(event.data)), { once: true }));
console.log(JSON.stringify(reply.result?.result?.value ?? reply.result?.exceptionDetails ?? reply, null, 2));
socket.close();
