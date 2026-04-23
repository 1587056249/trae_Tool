export function createStore<S>(initial: S) {
  let state = initial
  const subs = new Set<(s: S) => void>()

  return {
    getState: () => state,
    setState: (updater: (s: S) => S) => {
      state = updater(state)
      subs.forEach((fn) => fn(state))
    },
    subscribe: (fn: (s: S) => void) => {
      subs.add(fn)
      return () => subs.delete(fn)
    }
  }
}

