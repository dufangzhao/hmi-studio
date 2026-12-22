import type { DependencyList, EffectCallback, ReactElement, ReactNode, SetStateAction } from 'react'

let active: ReturnType<typeof createHookRenderer> | undefined

/** Run a component's hooks in Node. Tests commit effects and rerender explicitly after invoking props. */
export function createHookRenderer() {
  const slots: unknown[] = []
  const effects = new Map<number, { deps?: DependencyList; cleanup?: void | (() => void) }>()
  let pending: (() => void)[] = []
  let index = 0
  let stateWrites = 0

  const sameDeps = (a?: DependencyList, b?: DependencyList) =>
    a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))

  const hooks = {
    get stateWrites() { return stateWrites },
    useState<T>(initial: T | (() => T)) {
      const slot = index++
      if (!(slot in slots)) {
        const state = { value: typeof initial === 'function' ? (initial as () => T)() : initial,
          set(next: SetStateAction<T>) {
            stateWrites += 1
            state.value = typeof next === 'function' ? (next as (value: T) => T)(state.value) : next
          },
        }
        slots[slot] = state
      }
      const state = slots[slot] as { value: T; set: (next: SetStateAction<T>) => void }
      return [state.value, state.set] as const
    },
    useRef<T>(initial?: T) {
      const slot = index++
      if (!(slot in slots)) slots[slot] = { current: initial }
      return slots[slot]
    },
    useMemo<T>(read: () => T, deps?: DependencyList): T {
      const slot = index++
      const previous = slots[slot] as { value: T; deps?: DependencyList } | undefined
      if (previous && sameDeps(previous.deps, deps)) return previous.value
      const value = read()
      slots[slot] = { value, deps }
      return value
    },
    useEffect(effect: EffectCallback, deps?: DependencyList) {
      const slot = index++
      const previous = effects.get(slot)
      if (previous && sameDeps(previous.deps, deps)) return
      pending.push(() => {
        previous?.cleanup?.()
        effects.set(slot, { deps, cleanup: effect() })
      })
    },
    render<T>(component: () => T, beforeEffects?: (tree: T) => void): T {
      index = 0
      active = hooks
      let tree: T
      try {
        tree = component()
      } finally {
        active = undefined
      }
      beforeEffects?.(tree)
      const commit = pending
      pending = []
      commit.forEach((effect) => effect())
      return tree
    },
    unmount() {
      effects.forEach(({ cleanup }) => cleanup?.())
      effects.clear()
      slots.length = 0
    },
  }
  return hooks
}

export function mockReactHooks(react: typeof import('react')) {
  let generatedIds = 0
  return {
    ...react,
    useId: () => active ? active.useMemo(() => 'test-id-' + ++generatedIds, []) : react.useId(),
    useState: <T>(initial: T | (() => T)) => active ? active.useState(initial) : react.useState(initial),
    useRef: <T>(initial?: T) => active ? active.useRef(initial) : react.useRef(initial),
    useMemo: <T>(fn: () => T, deps: DependencyList) => active ? active.useMemo(fn, deps) : react.useMemo(fn, deps),
    useCallback: <T extends Function>(fn: T, deps: DependencyList) =>
      active ? active.useMemo(() => fn, deps) : react.useCallback(fn, deps),
    useEffect: (fn: EffectCallback, deps?: DependencyList) => active ? active.useEffect(fn, deps) : react.useEffect(fn, deps),
    useLayoutEffect: (fn: EffectCallback, deps?: DependencyList) =>
      active ? active.useEffect(fn, deps) : react.useLayoutEffect(fn, deps),
    useSyncExternalStore: <T>(subscribe: (listener: () => void) => () => void, read: () => T, serverRead?: () => T) =>
      active ? read() : react.useSyncExternalStore(subscribe, read, serverRead),
  }
}

export function findElement<P>(
  tree: ReactNode, matches: (element: ReactElement) => boolean,
): ReactElement<P> | undefined {
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const match = findElement<P>(child, matches)
      if (match) return match
    }
  } else if (tree && typeof tree === 'object' && 'props' in tree) {
    if (matches(tree)) return tree as ReactElement<P>
    return findElement<P>(tree.props.children, matches)
  }
}
