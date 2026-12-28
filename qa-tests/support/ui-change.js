/* Auto-tag: is a change a UI change? Deterministic, free — classifies file paths by extension. Used to decide
 * whether qa-generate should emit @visual design-conformance cases. Stack-agnostic (React/Blazor/Razor/Vue/…).
 * CLI:  node support/ui-change.js [gitRange]   (defaults HEAD~1..HEAD) — prints {isUi, uiFiles, components}. */
const path = require('path');

const UI_GLOBS = [
  /\.cshtml$/i, /\.razor$/i, /\.html?$/i,          // server-rendered markup
  /\.(jsx|tsx|vue|svelte)$/i,                        // SPA components
  /\.(css|scss|sass|less|styl)$/i,                   // styles
];

function classifyPaths(paths) {
  const uiFiles = (paths || []).filter((p) => UI_GLOBS.some((re) => re.test(p)));
  const components = [...new Set(uiFiles.map((p) => path.basename(p)))];
  return { isUi: uiFiles.length > 0, uiFiles, components };
}

module.exports = { classifyPaths, UI_GLOBS };

if (require.main === module) {
  const { execSync } = require('child_process');
  const range = process.argv[2] || 'HEAD~1..HEAD';
  let files = [];
  try {
    files = execSync(`git diff --name-only ${range}`, { cwd: path.resolve(__dirname, '..', '..') }).toString().split('\n').filter(Boolean);
  } catch (e) { console.error('git diff failed:', e.message); process.exit(2); }
  const r = classifyPaths(files);
  console.log(JSON.stringify({ range, ...r }, null, 2));
}
