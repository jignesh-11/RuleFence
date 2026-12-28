/* cucumber-js config. Runs the extracted features against the running app.
 * Report: reports/acceptance.html (+ console progress). */
// ACCEPTANCE_FEATURE_PATHS (path-delimiter separated) scopes the run to specific feature files — the
// scenario-gate sets it so a gate for one change runs ONLY that change's scenarios (cucumber-js positional
// paths do NOT reliably override config paths, so we override here where we control the config).
const featurePaths = process.env.ACCEPTANCE_FEATURE_PATHS
  ? process.env.ACCEPTANCE_FEATURE_PATHS.split(require('path').delimiter).filter(Boolean)
  : ['.extracted/**/*.feature'];
// ACCEPTANCE_NAME_FILTERS (a JSON array of regex strings) narrows the run to the scenarios whose names match
// any of them. The scenario-gate's `--only` re-run sets it. Passed through the environment, not the command
// line, because scenario names are full of characters a shell would mangle (cmd.exe treats ^ as an escape).
let nameFilters = [];
try { nameFilters = JSON.parse(process.env.ACCEPTANCE_NAME_FILTERS || '[]'); } catch { nameFilters = []; }
// base_url + headed come from openspec/config.yaml (env overrides) rather than a hardcoded port/flag.
const { loadAcceptanceConfig } = require('./support/acceptance-config');
const acceptanceCfg = loadAcceptanceConfig();

module.exports = {
  default: {
    paths: featurePaths,
    ...(Array.isArray(nameFilters) && nameFilters.length ? { name: nameFilters } : {}),
    require: ['support/**/*.js', 'step_definitions/**/*.js'],
    format: ['progress-bar', 'html:reports/acceptance.html', 'summary'],
    formatOptions: { snippetInterface: 'async-await' },
    worldParameters: {
      baseUrl: acceptanceCfg.baseUrl,
      headless: !acceptanceCfg.headed,
    },
  },
};
