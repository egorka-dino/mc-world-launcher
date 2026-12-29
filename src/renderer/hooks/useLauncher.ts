import { useCallback, useEffect, useRef, useState } from 'react'
import type { ErrorCode } from '@shared/errors'
import type { AppInfo, IpcResult, LauncherBridge, Unsubscribe } from '@shared/ipc'
import type { GameState, InstallStatus } from '@shared/lifecycle'
import type { ExternalServersState } from '@shared/externalServers'
import type { MissingModsState } from '@shared/friendMods'
import type { FriendsState } from '@shared/friends'
import type { ServerListState } from '@shared/servers'
import type { SessionSummary } from '@shared/session'
import type { Settings, SettingsPatch } from '@shared/settings'
import type { UpdateState } from '@shared/update'
import type { VersionList } from '@shared/versions'
import { invoke } from '../bridge'
import { documentPollerEnv, startPolling } from '../lib/statusPoller'
import type { PollerEnv } from '../lib/statusPoller'

function useBridgeValue<T>(
  read: () => Promise<IpcResult<T>>,
  subscribe?: (cb: (value: T) => void) => Unsubscribe,
) {
  const [value, setValue] = useState<T>()
  const [error, setError] = useState<ErrorCode>()
  useEffect(() => {
    let active = true
    let receivedEvent = false
    const unsubscribe = subscribe?.((next) => {
      receivedEvent = true
      setValue(next)
    })
    void invoke(read).then((result) => {
      if (!active || receivedEvent) return
      if (result.ok) {
        setValue(result.value)
        setError(undefined)
      } else setError(result.error.code)
    })
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [read, subscribe])
  return { value, setValue, error }
}

export function useWhatsNew(bridge: LauncherBridge) {
  return useBridgeValue(bridge.update.whatsNew)
}

export function useGameState(bridge: LauncherBridge) {
  const [lastInstall, setLastInstall] = useState<InstallStatus>('unknown')
  const remember = useCallback((state: GameState) => {
    if (state.seedWorld || state.serverVersion) return
    if (state.kind === 'idle') setLastInstall(state.install)
    else if (state.kind === 'launching' || state.kind === 'running') setLastInstall('installed')
  }, [])
  const read = useCallback(async () => {
    const result = await bridge.game.state()
    if (result.ok) remember(result.value)
    return result
  }, [bridge, remember])
  const subscribe = useCallback(
    (receive: (state: GameState) => void) =>
      bridge.on.gameState((state) => {
        remember(state)
        receive(state)
      }),
    [bridge, remember],
  )
  const { value, error } = useBridgeValue<GameState>(read, subscribe)
  return { game: value, gameError: error, lastInstall }
}

export function useSession(bridge: LauncherBridge) {
  const { value, setValue } = useBridgeValue<SessionSummary>(bridge.session.get, bridge.on.sessionChanged)
  const active = value?.accounts?.find((account) => account.id === value.activeAccountId)
  const activeId = active?.needsLogin ? undefined : active?.id
  useEffect(() => {
    if (!activeId) return
    let lastAttempt = -Infinity
    function recheck() {
      if (Date.now() - lastAttempt < 30_000) return
      lastAttempt = Date.now()
      void invoke(bridge.session.recheck)
    }
    recheck()
    window.addEventListener('focus', recheck)
    return () => window.removeEventListener('focus', recheck)
  }, [bridge, activeId])
  const saveNickname = useCallback(
    async (nickname: string) => {
      const result = await invoke(() => bridge.session.setNickname(nickname))
      if (result.ok) setValue(result.value)
      return result
    },
    [bridge, setValue],
  )
  return { session: value, saveNickname }
}

export function usePlayerNames(bridge: LauncherBridge, state: ServerListState | undefined, accountId: string | undefined) {
  const online = JSON.stringify(state?.servers.filter((server) => server.status === 'online').map((server) => server.id) ?? [])
  const [revision, retry] = useState(0)
  const [names, setNames] = useState<{ accountId: string; online: string; revision: number; players: Record<string, string[]> }>()
  useEffect(() => {
    if (!accountId || online === '[]') return
    let active = true
    const stop = startPolling(async () => {
      const result = await invoke(() => bridge.servers.players(accountId))
      if (active) setNames({ accountId, online, revision, players: result.ok ? result.value : {} })
    }, documentPollerEnv())
    return () => { active = false; stop() }
  }, [bridge, accountId, online, revision])
  return {
    names: accountId && names?.accountId === accountId && names.online === online && names.revision === revision ? names.players : undefined,
    refresh: () => retry((previous) => previous + 1),
  }
}

export function useSettings(bridge: LauncherBridge) {
  const { value, setValue, error } = useBridgeValue<Settings>(bridge.settings.get)
  const updateSettings = useCallback(
    async (patch: SettingsPatch) => {
      const result = await invoke(() => bridge.settings.update(patch))
      if (result.ok) setValue(result.value)
      return result
    },
    [bridge, setValue],
  )
  return { settings: value, settingsError: error, updateSettings }
}

export function useVersions(bridge: LauncherBridge, includeUnverified: boolean, revision: number) {
  const read = useCallback(() => bridge.versions.list({ includeUnverified }), [bridge, includeUnverified])
  // A refresh revision remounts this query, even when the version filter is unchanged.
  const query = useCallback(() => {
    void revision
    return read()
  }, [read, revision])
  const { value, error } = useBridgeValue<VersionList>(query)
  return { versions: error ? undefined : value, versionsError: error }
}

export function useAppInfo(bridge: LauncherBridge) {
  const { value, error } = useBridgeValue<AppInfo>(bridge.app.info)
  return { appInfo: value, appError: error }
}

export function useUpdateState(bridge: LauncherBridge) {
  const { value } = useBridgeValue<UpdateState>(bridge.update.state, bridge.on.updateState)
  return value
}

/** A list older than this is fetched again when the window comes back to the front. */
const SERVERS_STALE_MS = 60_000

export function useServers(bridge: LauncherBridge, pollerEnv: () => PollerEnv = documentPollerEnv) {
  const { value, setValue } = useBridgeValue<ServerListState>(bridge.servers.state, bridge.on.serversState)
  const lastAttempt = useRef(0)
  const refresh = useCallback(async () => {
    lastAttempt.current = Date.now()
    const result = await invoke(bridge.servers.refresh)
    if (result.ok) setValue(result.value)
  }, [bridge, setValue])
  const fetchedAt = value?.fetchedAt ?? null
  const source = value?.source ?? null
  useEffect(() => {
    function onFocus() {
      // A saved copy (source 'cache') is old by definition: try the site again.
      if (source === 'network' && fetchedAt !== null && Date.now() - fetchedAt < SERVERS_STALE_MS) return
      if (Date.now() - lastAttempt.current < SERVERS_STALE_MS / 2) return
      void refresh()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [fetchedAt, source, refresh])
  // "Кто на сервере": live player counts every 30 s while the window is on screen (paused when hidden or minimized).
  useEffect(() => startPolling(() => invoke(bridge.servers.refreshStatuses), pollerEnv()), [bridge, pollerEnv])
  return { servers: value, refreshServers: refresh }
}

/** Friends servers: the state from main, kept current by its pushes. */
export function useFriends(bridge: LauncherBridge) {
  const { value, setValue } = useBridgeValue<FriendsState>(bridge.friends.state, bridge.on.friendsState)
  return { friends: value, setFriends: setValue }
}

const FRIENDS_STATUS_INTERVAL_MS = 20_000

/** The online status of the friends' servers while they are on screen: in «Друзья», in the servers panel, or in both. */
export function useFriendsPolling(bridge: LauncherBridge, shown: boolean) {
  useEffect(() => {
    if (shown) return startPolling(() => invoke(bridge.friends.refresh), documentPollerEnv(), FRIENDS_STATUS_INTERVAL_MS)
  }, [bridge, shown])
}

/** The mods a server has refused the game without. */
export function useMissingMods(bridge: LauncherBridge) {
  return useBridgeValue<MissingModsState | null>(bridge.missingMods.state, bridge.on.missingMods).value
}

/** Third-party servers: the state from main, kept current by its pushes. */
export function useExternalServers(bridge: LauncherBridge) {
  return useBridgeValue<ExternalServersState>(bridge.external.state, bridge.on.externalState).value
}
