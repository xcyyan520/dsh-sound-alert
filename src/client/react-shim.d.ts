/**
 * Minimal React shim for the client bundle. DSH's ModuleLoader provides
 * `react` at runtime; we only use createElement/useEffect/useRef here.
 */
declare module 'react' {
  export = React
}

declare const React: {
  createElement(type: any, props?: any, ...children: any[]): any
  useEffect(effect: () => void | (() => void), deps?: readonly any[]): void
  useRef<T>(initialValue: T | null): { current: T | null }
}