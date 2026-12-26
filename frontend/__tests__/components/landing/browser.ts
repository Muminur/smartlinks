/** Stand-ins for the browser APIs that the landing page's animations use and jsdom lacks */
export function stubBrowserApis() {
  window.matchMedia = jest.fn().mockReturnValue({
    matches: false,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  });
  // The animation library restores the scroll position after measuring a height
  window.scrollTo = jest.fn();
  // Nothing ever scrolls into view: sections stay in their first animation state
  global.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
}
