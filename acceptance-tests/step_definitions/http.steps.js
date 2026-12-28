const { Given, When, Then } = require('@cucumber/cucumber');
const assert = require('assert');

// The @auth hook has already signed the browser context in; page.request reuses its cookies,
// so these HTTP checks run authenticated — fast, no rendering.
Given('I am signed in to the app', function () {
  // auth handled by the @auth Before hook
});

When('I request {string} as the authenticated user', async function (path) {
  this.httpResponse = await this.page.request.get(this.url(path));
});

Then('the response status is {int}', function (code) {
  const actual = this.httpResponse.status();
  this.attach(`GET -> ${actual}`);
  assert.equal(actual, code, `expected HTTP ${code}, got ${actual}`);
});
