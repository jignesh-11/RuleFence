/* Steps shared by every capability. Kept OUT of any one capability's glue file so a capability can be
 * extracted, ported or restructured without silently turning another capability's scenarios into undefined
 * steps. The BeforeAll hook (support/hooks.js) boots or attaches the app before any scenario runs. */
const { Given } = require('@cucumber/cucumber');

Given('the application is running', function () {
  // Intentionally empty: the hook owns app lifecycle. This step exists so scenarios can state the precondition.
});
