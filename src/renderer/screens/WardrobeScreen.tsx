import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { Check, ExternalLink, Layers, LoaderCircle, Minus, Plus, RotateCcw, Shirt } from 'lucide-react'
import type { PublicError } from '@shared/errors'
import type { LauncherBridge } from '@shared/ipc'
import type { SessionSummary } from '@shared/session'
import { skinsSupported } from '@shared/skins'
import { skinLayout } from '@shared/wardrobe'
import type { WardrobeCape, WardrobeKind, WardrobeSkin } from '@shared/wardrobe'
import defaultSkinUrl from '../assets/default-skin.png'
import { invoke } from '../bridge'
import { McWorldSignInDialog } from '../components/McWorldSignInDialog'
import { HeadImage } from '../components/PlayerHead'
import { StatusIcon } from '../components/Status'
import { Button, IconButton } from '../components/ui/Button'
import { BACK_YAW, CapeThumb, FRONT_YAW, MAX_ZOOM, MIN_ZOOM, SkinModel, SkinThumb } from '../components/wardrobe/SkinModel'
import type { PreviewTexture } from '../components/wardrobe/SkinModel'
import { useWardrobe } from '../hooks/useWardrobe'
import type { Collection, TextureEntry } from '../hooks/useWardrobe'
import { errorCopy, t } from '../i18n/t'

const DEFAULT_SKIN: PreviewTexture = { src: defaultSkinUrl, layout: 'modern' }

type Preview = { skins?: string | undefined; capes?: string | null | undefined }
type Notice = { tone: 'info' | 'error'; text: string }

function skinTexture(entry: TextureEntry | undefined, item: WardrobeSkin | undefined): PreviewTexture | 'loading' | 'error' | null {
  if (!item) return null
  if (entry === undefined || entry === 'loading') return 'loading'
  if (entry === 'error') return 'error'
  const layout = skinLayout(entry.width, entry.height)
  const matches = item.width === 0 || (entry.width === item.width && entry.height === item.height)
  return layout && matches ? { src: entry.dataUrl, layout } : 'error'
}

function capeTexture(entry: TextureEntry | undefined): PreviewTexture | 'loading' | 'error' {
  if (entry === undefined || entry === 'loading') return 'loading'
  if (entry === 'error') return 'error'
  return entry.width === 64 && entry.height === 32 ? { src: entry.dataUrl, layout: 'legacy' } : 'error'
}

function message(error: PublicError): string {
  const { title, hint } = errorCopy(error)
  return `${title}. ${hint}`
}

/**
 * The player's skins and capes from MC World (ARCHITECTURE §17): pick an item to try it on the model, then wear it. Wearing
 * changes the profile on the site, so the choice is the same in game, on the site and after a restart.
 */
interface WardrobeProps {
  bridge: LauncherBridge
  session: SessionSummary | undefined
  selected: string
  accountHead: string | null
  onSkinChanged(): void
}

export function WardrobeScreen(props: WardrobeProps) {
  const { session } = props
  const account = session?.accounts?.find((item) => item.id === session.activeAccountId)
  const blocked = account ? account.needsLogin && !account.offlineFallback : false
  const accountId = account && !blocked ? account.id : undefined
  // A new account starts from scratch: no collections, textures, previews or messages of the previous one survive.
  return <WardrobeView key={accountId ?? 'local'} {...props} accountId={accountId} blocked={blocked} />
}

function WardrobeView({
  bridge,
  session,
  selected,
  accountHead,
  onSkinChanged,
  accountId,
  blocked,
}: WardrobeProps & { accountId: string | undefined; blocked: boolean }) {
  const account = session?.accounts?.find((item) => item.id === session.activeAccountId)
  const wardrobe = useWardrobe(bridge, accountId)
  const { collections } = wardrobe
  const [tab, setTab] = useState<WardrobeKind>('skins')
  const [preview, setPreview] = useState<Preview>({})
  const [yaw, setYaw] = useState(FRONT_YAW)
  const [zoom, setZoom] = useState(1)
  const [applying, setApplying] = useState(false)
  const [notice, setNotice] = useState<Notice>()
  const [consent, setConsent] = useState<'idle' | 'pending'>('idle')
  const [consentMessage, setConsentMessage] = useState<string>()
  const [signingIn, setSigningIn] = useState(false)
  const hintId = useId()

  const skins = collections.skins
  const capes = collections.capes
  const shownSkinId = preview.skins ?? skins.activeId
  // The active skin may lie beyond the pages read so far: draw it as classic until its metadata arrives.
  const shownSkin = skins.items.find((item) => item.id === shownSkinId) ??
    (shownSkinId ? { id: shownSkinId, name: t('wardrobe.activeSkin'), width: 0, height: 0, revision: 0, createdAt: '', updatedAt: '', model: 'classic' as const } : undefined)
  const shownCapeId = preview.capes !== undefined ? preview.capes : capes.activeId
  const shownCape = capes.items.find((item) => item.id === shownCapeId)
  const consentNeeded = [skins, capes].some((item) => item.status === 'error' && item.error?.code === 'WARDROBE_CONSENT_REQUIRED')

  const skinState = !accountId || (skins.status !== 'loading' && shownSkinId === null)
    ? DEFAULT_SKIN
    : skins.status === 'loading' ? 'loading' : skinTexture(wardrobe.texture('skins', shownSkin), shownSkin)
  const capeState = shownCape ? capeTexture(wardrobe.texture('capes', shownCape)) : null
  const modelSkin = skinState ?? DEFAULT_SKIN
  const model = shownSkin?.model ?? 'classic'

  function choose(kind: WardrobeKind, id: string | null) {
    setNotice(undefined)
    const active = collections[kind].activeId
    setPreview((value) => ({ ...value, [kind]: id === active ? undefined : id }))
    setYaw(kind === 'capes' && id !== null ? BACK_YAW : FRONT_YAW)
  }

  function switchTab(kind: WardrobeKind) {
    setTab(kind)
    setNotice(undefined)
    setYaw(kind === 'capes' && shownCapeId ? BACK_YAW : FRONT_YAW)
  }

  /** Wear everything tried on (skin first, then cape). Stops at the first item that does not go through. */
  async function apply() {
    if (applying || pendingKinds.length === 0) return
    setApplying(true)
    setNotice(undefined)
    let worn = false
    for (const kind of pendingKinds) {
      const result = await wardrobe.apply(kind, preview[kind] ?? null)
      if (!result) break
      if (!result.ok) {
        setNotice({ tone: 'error', text: message(result.error) })
        break
      }
      if (result.outcome === 'applied') {
        worn = true
        setPreview((value) => ({ ...value, [kind]: undefined }))
        if (kind === 'skins') onSkinChanged()
        continue
      }
      if (result.outcome === 'missing') setPreview((value) => ({ ...value, [kind]: undefined }))
      setNotice({ tone: 'error', text: t(result.outcome === 'conflict' ? 'wardrobe.conflict' : result.outcome === 'missing' ? 'wardrobe.missing' : 'wardrobe.noProfile') })
      worn = false
      break
    }
    setApplying(false)
    if (worn) setNotice({ tone: 'info', text: t('wardrobe.applied') })
  }

  async function authorize() {
    if (!accountId || consent === 'pending') return
    setConsent('pending')
    setConsentMessage(undefined)
    const result = await invoke(() => bridge.wardrobe.authorize(accountId))
    setConsent('idle')
    if (result.ok) wardrobe.reload()
    else setConsentMessage(result.error.code === 'CANCELLED' ? t('wardrobe.consentCancelled') : message(result.error))
  }

  const pending = preview[tab]
  const collection = collections[tab]
  // Every kind with an item tried on but not worn yet gets its own row, whichever tab is open.
  const pendingKinds = (['skins', 'capes'] as const).filter((kind) =>
    preview[kind] !== undefined && preview[kind] !== collections[kind].activeId && collections[kind].status === 'ready')
  const pendingName = (kind: WardrobeKind) => preview[kind] === null
    ? t('wardrobe.noCape')
    : (collections[kind].items as { id: string; name: string }[]).find((item) => item.id === preview[kind])?.name
  const modelLabel = t('wardrobe.modelLabel', {
    skin: shownSkin?.name ?? t('wardrobe.defaultLook'),
    cape: shownCape ? `, ${t('wardrobe.capeOn', { name: shownCape.name })}` : '',
  })

  return (
    <div className="workspace-page">
      <h1>{t('nav.wardrobe')}</h1>
      <div className="wardrobe-grid">
        <section className="workspace-panel wardrobe-preview" aria-label={t('wardrobe.avatar')}>
          <div className="flex items-center gap-2 min-w-0">
            <HeadImage src={accountHead} size={28} />
            <span className="bottom-label min-w-0">
              <strong className="truncate">{session?.nickname ?? t('profile.local')}</strong>
              <small className="truncate">
                {shownSkin
                  ? `${shownSkin.name} · ${model === 'slim' ? 'Slim' : 'Classic'}`
                  : accountId && skins.status === 'error' ? t('wardrobe.lookUnknown') : accountId && skins.status === 'loading' ? '…' : t('wardrobe.defaultLook')}
              </small>
            </span>
          </div>
          {modelSkin && modelSkin !== 'loading' && modelSkin !== 'error' ? (
            <SkinModel
              skin={modelSkin}
              model={model}
              cape={capeState && capeState !== 'loading' && capeState !== 'error' ? capeState : null}
              yaw={yaw}
              zoom={zoom}
              label={modelLabel}
              describedBy={hintId}
              hint={t('wardrobe.modelHint')}
              onYaw={setYaw}
            />
          ) : (
            <div className="skin-stage" role="status">
              {modelSkin === 'error' ? (
                <span className="workspace-state-inline">{t('wardrobe.noPreview')}</span>
              ) : (
                <LoaderCircle className="animate-spin" size={28} aria-label={t('wardrobe.loading')} />
              )}
            </div>
          )}
          <div className="wardrobe-tools">
            <Button className="ui-button-compact" aria-pressed={Math.abs(((yaw % 360) + 360) % 360 - 180) > 90} onClick={() => setYaw(FRONT_YAW)}>
              {t('wardrobe.front')}
            </Button>
            <Button className="ui-button-compact" aria-pressed={Math.abs(((yaw % 360) + 360) % 360 - 180) <= 90} onClick={() => setYaw(BACK_YAW)}>
              {t('wardrobe.back')}
            </Button>
            <IconButton label={t('wardrobe.zoomOut')} disabled={zoom <= MIN_ZOOM} onClick={() => setZoom((value) => Math.max(MIN_ZOOM, Math.round((value - 0.1) * 10) / 10))}>
              <Minus size={16} aria-hidden />
            </IconButton>
            <IconButton label={t('wardrobe.zoomIn')} disabled={zoom >= MAX_ZOOM} onClick={() => setZoom((value) => Math.min(MAX_ZOOM, Math.round((value + 0.1) * 10) / 10))}>
              <Plus size={16} aria-hidden />
            </IconButton>
          </div>
          {accountId && !consentNeeded && (pendingKinds.length > 0 || notice) && (
            <div className="wardrobe-actions" aria-live="polite">
              {pendingKinds.length > 0 && (
                <div className="wardrobe-apply">
                  <span className="bottom-label min-w-0 flex-1">
                    <small>{t('wardrobe.trying')}</small>
                    <strong className="line-clamp-2 break-words">{pendingKinds.map(pendingName).join(' · ')}</strong>
                  </span>
                  <Button
                    variant="primary"
                    className="ui-button-compact"
                    onClick={() => void apply()}
                    disabled={applying || pendingKinds.some((kind) => !collections[kind].hasProfile)}
                  >
                    {applying ? <LoaderCircle className="animate-spin" size={16} aria-hidden /> : <Check size={16} aria-hidden />}
                    {pendingKinds.length === 1 && preview.capes === null ? t('wardrobe.removeCape') : t('wardrobe.apply')}
                  </Button>
                  <IconButton label={t('wardrobe.cancelPreview')} disabled={applying} onClick={() => setPreview({})}>
                    <RotateCcw size={16} aria-hidden />
                  </IconButton>
                </div>
              )}
              {notice && (
                <p role={notice.tone === 'error' ? 'alert' : 'status'} className={notice.tone === 'error' ? 'wardrobe-notice error' : 'wardrobe-notice'}>
                  {notice.text}
                </p>
              )}
            </div>
          )}
          <p id={hintId} className="sr-only">{t('wardrobe.modelHint')}</p>
          {!skinsSupported(selected) && <p className="wardrobe-hint">{t('skins.unsupported')}</p>}
        </section>

        <section className="wardrobe-details" aria-label={t('wardrobe.collection')}>
          <div className="wardrobe-tabs" role="group" aria-label={t('wardrobe.sections')}>
            <Button variant={tab === 'skins' ? 'primary' : 'default'} aria-pressed={tab === 'skins'} onClick={() => switchTab('skins')}>
              <Shirt size={16} aria-hidden />
              {t('wardrobe.skins')}
            </Button>
            <Button variant={tab === 'capes' ? 'primary' : 'default'} aria-pressed={tab === 'capes'} onClick={() => switchTab('capes')}>
              <Layers size={16} aria-hidden />
              {t('wardrobe.capes')}
            </Button>
          </div>

          {!account ? (
            <div className="workspace-state">
              <p>{t('wardrobe.local')}</p>
              <Button onClick={() => setSigningIn(true)}>{t('accounts.add')}</Button>
            </div>
          ) : blocked ? (
            <p className="workspace-state">{t('wardrobe.reauth')}</p>
          ) : consentNeeded ? (
            <div className="workspace-state" aria-busy={consent === 'pending'}>
              <strong>{t('wardrobe.consentTitle')}</strong>
              <p>{consent === 'pending' ? t('wardrobe.consentPending') : t('wardrobe.consentText')}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button onClick={() => void authorize()} disabled={consent === 'pending'}>
                  {consent === 'pending' && <LoaderCircle className="animate-spin" size={16} aria-hidden />}
                  {t('wardrobe.consentAction')}
                </Button>
                {consent === 'pending' && (
                  <Button onClick={() => void invoke(bridge.session.cancelSignIn)}>{t('action.cancel')}</Button>
                )}
              </div>
              {consentMessage && <p role="alert" className="text-sm">{consentMessage}</p>}
            </div>
          ) : (
            <CollectionView
              kind={tab}
              collection={collection}
              activeId={collection.activeId}
              previewId={pending}
              texture={wardrobe.texture}
              onChoose={(id) => choose(tab, id)}
              onRetry={() => {
                // One outage usually fails both sections; retry every one that failed.
                for (const kind of ['skins', 'capes'] as const) if (collections[kind].status === 'error') void wardrobe.load(kind)
              }}
              onMore={() => void wardrobe.loadMore(tab)}
              onOpenProfile={() => void invoke(bridge.session.openProfile)}
              canOpenProfile={account.nickname !== null}
            />
          )}

          {accountId && !consentNeeded && (
            <Button variant="ghost" className="wardrobe-site ui-button-compact" onClick={() => void invoke(bridge.session.openProfile)}>
              <ExternalLink size={15} aria-hidden />
              {t('wardrobe.create')}
            </Button>
          )}
        </section>
      </div>
      {signingIn && <McWorldSignInDialog bridge={bridge} disabled={false} onDismiss={() => setSigningIn(false)} />}
    </div>
  )
}

function CollectionView({
  kind,
  collection,
  activeId,
  previewId,
  texture,
  onChoose,
  onRetry,
  onMore,
  onOpenProfile,
  canOpenProfile,
}: {
  kind: WardrobeKind
  collection: Collection<WardrobeSkin> | Collection<WardrobeCape>
  activeId: string | null
  previewId: string | null | undefined
  texture(kind: WardrobeKind, item: { id: string; revision: number }): TextureEntry | undefined
  onChoose(id: string | null): void
  onRetry(): void
  onMore(): void
  onOpenProfile(): void
  canOpenProfile: boolean
}) {
  if (collection.status === 'loading') {
    return (
      <p className="workspace-state" role="status">
        <StatusIcon icon={LoaderCircle} spin tone="busy" size={22} label={t('wardrobe.loading')} />
      </p>
    )
  }
  if (collection.status === 'error') {
    return (
      <div className="workspace-state" role="alert">
        <strong>{t('wardrobe.failed')}</strong>
        <p>{collection.error ? message(collection.error) : ''}</p>
        <Button onClick={onRetry}>{t('action.retry')}</Button>
      </div>
    )
  }
  const items = collection.items as (WardrobeSkin | WardrobeCape)[]
  const selectedId = previewId !== undefined ? previewId : activeId
  return (
    <>
      {!collection.hasProfile && (
        <div className="workspace-state">
          <p>{t('wardrobe.noProfile')}</p>
          {canOpenProfile && <Button onClick={onOpenProfile}>{t('wardrobe.openProfile')}</Button>}
        </div>
      )}
      {items.length === 0 && kind === 'skins' ? (
        <p className="workspace-state">{t('wardrobe.emptySkins')}</p>
      ) : (
        <ul className="wardrobe-tiles" aria-label={t(kind === 'skins' ? 'wardrobe.skins' : 'wardrobe.capes')}>
          {kind === 'capes' && (
            <li>
              <Tile name={t('wardrobe.noCape')} active={activeId === null} selected={selectedId === null} onClick={() => onChoose(null)}>
                <Shirt size={30} aria-hidden className="text-text-soft" />
              </Tile>
            </li>
          )}
          {items.map((item) => {
            const entry = texture(kind, item)
            const preview = 'model' in item ? skinTexture(entry, item) : capeTexture(entry)
            return (
              <li key={item.id}>
                <Tile
                  name={item.name}
                  tag={'model' in item ? (item.model === 'slim' ? 'Slim' : undefined) : item.elytra ? t('wardrobe.elytra') : undefined}
                  active={item.id === activeId}
                  selected={item.id === selectedId}
                  onClick={() => onChoose(item.id)}
                >
                  {preview === 'loading' || preview === null ? (
                    <LoaderCircle className="animate-spin text-text-soft" size={18} aria-hidden />
                  ) : preview === 'error' ? (
                    <span className="wardrobe-tile-missing">{t('wardrobe.noPreview')}</span>
                  ) : 'model' in item ? (
                    <SkinThumb skin={preview} model={item.model} size={2.5} />
                  ) : (
                    <CapeThumb cape={preview} size={3} />
                  )}
                </Tile>
              </li>
            )
          })}
        </ul>
      )}
      {items.length === 0 && kind === 'capes' && <p className="wardrobe-notice">{t('wardrobe.emptyCapes')}</p>}
      {collection.nextCursor && (
        <div className="flex flex-col items-center gap-1">
          <Button className="ui-button-compact" onClick={onMore} disabled={collection.loadingMore}>
            {collection.loadingMore && <LoaderCircle className="animate-spin" size={15} aria-hidden />}
            {t('wardrobe.more')}
          </Button>
          {collection.moreError && <p role="alert" className="wardrobe-notice error">{message(collection.moreError)}</p>}
        </div>
      )}
    </>
  )
}

function Tile({
  name,
  tag,
  active,
  selected,
  onClick,
  children,
}: {
  name: string
  tag?: string | undefined
  active: boolean
  selected: boolean
  onClick(): void
  children: ReactNode
}) {
  return (
    <button type="button" className="wardrobe-tile" aria-pressed={selected} data-active={active || undefined} onClick={onClick}>
      {active && (
        <span className="wardrobe-tick" title={t('wardrobe.active')}>
          <Check size={13} aria-hidden />
          <span className="sr-only">{t('wardrobe.active')}</span>
        </span>
      )}
      <span className="wardrobe-tile-art">{children}</span>
      <span className="truncate max-w-full">{name}</span>
      {tag && <small className="wardrobe-tag">{tag}</small>}
    </button>
  )
}
