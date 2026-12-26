import '@testing-library/jest-dom';

/**
 * Tests never reach the network. A request that no test has mocked fails as a
 * network error inside this process instead of being sent, so a test run
 * cannot touch a server that happens to listen on the API's address.
 */
if (typeof XMLHttpRequest !== 'undefined') {
  XMLHttpRequest.prototype.send = function send(this: XMLHttpRequest) {
    this.dispatchEvent(new ProgressEvent('error'));
  };
}
