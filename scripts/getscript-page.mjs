// Builds /getscript/index.html from site/index.html: the same page and app.js, in "script" mode
// (transcript first, AI check on request), with its own title and words. Assets stay under /scriptcheck/.
//   node scripts/getscript-page.mjs [site/index.html]  -> prints the page
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const SWAPS = [
  [/<link rel="canonical" href="[^"]*">/, '<link rel="canonical" href="https://www.michael-han.com/getscript/">'],
  [/<title>[^<]*<\/title>/, '<title>Get the script: the transcript of any reel, TikTok or YouTube video</title>'],
  [/<meta name="description" content="[^"]*">/, '<meta name="description" content="Paste an Instagram reel, TikTok or YouTube link and get what\'s said in it as text, ready to copy. Then check whether AI wrote it, if you like.">'],
  [/<meta property="og:title" content="[^"]*">/, '<meta property="og:title" content="Get the script">'],
  [/<meta property="og:description" content="[^"]*">/, '<meta property="og:description" content="The words of any reel, TikTok or YouTube video, ready to copy.">'],
  [/href="style\.css/, 'href="/scriptcheck/style.css'],
  [/src="app\.js/, 'src="/scriptcheck/app.js'],
  [/href="study\/"/, 'href="/scriptcheck/study/"'],
  [/<body>/, '<body data-mode="script">'],
  [/<h1>[^<]*<\/h1>/, '<h1>Get the script</h1>'],
  [/<p class="tagline">[^<]*<\/p>/, '<p class="tagline">Paste an Instagram reel, TikTok or YouTube link to get what\'s said in it, ready to copy. Want to know if AI wrote it? That\'s one more tap.</p>'],
  [/(<button id="go" class="go" type="submit">)Check(<\/button>)/, '$1Get script$2'],
];

export function getscriptPage(html) {
  for (const [re, to] of SWAPS) {
    if (!re.test(html)) throw new Error('getscript page: no match for ' + re);
    html = html.replace(re, to);
  }
  return html;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const src = process.argv[2] || new URL('../site/index.html', import.meta.url);
  process.stdout.write(getscriptPage(fs.readFileSync(src, 'utf8')));
}
