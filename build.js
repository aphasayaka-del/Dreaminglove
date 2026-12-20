// 把 index.html、两份样式和两份脚本并成一个文件：dist/xiaochuang-dream.html
// 方便只想下载一个文件、直接在手机上打开的人。用法：node build.js
const fs = require('fs'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
let html = read('index.html');
html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (m, f) => '<style>\n' + read(f).trim() + '\n</style>');
html = html.replace(/<script src="([^"]+)"><\/script>/g, (m, f) => '<script>\n' + read(f).trim().replace(/<\/script/gi, '<\\/script') + '\n</script>');
if (/<link rel="stylesheet"|<script src=/.test(html)) throw new Error('还有没并进去的文件');
fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dist', 'xiaochuang-dream.html'), html);
console.log('dist/xiaochuang-dream.html', Buffer.byteLength(html), 'bytes');
