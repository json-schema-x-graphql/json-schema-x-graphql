// Jest setup file for DOM testing
import "@testing-library/jest-dom";

// Mock localStorage with real in-memory semantics for persistence tests.
const store = new Map();
const localStorageMock = {
  getItem: jest.fn((key) => (store.has(key) ? store.get(key) : null)),
  setItem: jest.fn((key, value) => store.set(key, String(value))),
  removeItem: jest.fn((key) => store.delete(key)),
  clear: jest.fn(() => store.clear()),
  key: jest.fn((index) => [...store.keys()][index] ?? null),
  get length() {
    return store.size;
  },
};

// jsdom >=31 exposes localStorage as a getter-only window property.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  writable: true,
  value: localStorageMock,
});

// Mock URL.createObjectURL
global.URL.createObjectURL = jest.fn(() => "mock-url");
global.URL.revokeObjectURL = jest.fn();

// Mock ResizeObserver for @xyflow/react
class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}
global.ResizeObserver = ResizeObserverMock;

// Reset mocks before each test
beforeEach(() => {
  store.clear();
  jest.clearAllMocks();
});
