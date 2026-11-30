import { useCallback, useState, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type TextStyle } from 'react-native'
import { Image } from 'expo-image'
import { useFocusEffect, useRouter } from 'expo-router'
import { supabase } from '@/lib/supabase'
import { useSession } from '@/lib/session'
import { useToast } from '@/lib/toast'
import { useTheme } from '@/theme'
import { fmtDate, money } from '@/lib/format'
import { Amount, Btn, Card, Txt, fmt } from '@/components/ui'
import { TopNav, pageContent } from '@/components/shell'
import { ConfirmDialog } from '@/components/dialogs'
import { ArticleDialog, BcpDialog, ReserveCheckDialog, type ReserveCheck } from '@/components/home-dialogs'

type Article = { id: string; title: string; body: string; created_at: string; updated_at: string | null; profiles: { username: string } | null }
type Stats = {
  rate: string; reserve: number; exchanges: number; volume: string
  offers: number; requests: number; newOffers: number; newRequests: number
}
type TileKey = 'rate' | 'reserve' | 'offers' | 'requests' | 'exchanges'

// Sotto i 950 px i cinque riquadri non stanno su una riga: si passa a 2 + 3.
const ONE_ROW_WIDTH = 950
// Telefono: etichette corte, così non vanno a capo dentro il riquadro.
const SHORT_LABEL_WIDTH = 600
// "Nuovi" annunci: pubblicati nelle ultime 24 ore e ancora aperti.
const NEW_WINDOW_MS = 24 * 60 * 60 * 1000

// Numero grande con il bagliore colorato, come Riserva e Scambi.
const big = (color: string, glow: string): TextStyle => ({
  fontSize: 34, lineHeight: 40, color,
  textShadowColor: glow, textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 12,
})

// Riquadri colorati come i vecchi pulsanti di Offerte e Richieste, ma più scuri,
// così il numero acceso sopra resta leggibile.
const OFFERS_TINT = '#11321c'
const REQUESTS_TINT = '#3b2b07'
// Sui riquadri colorati le etichette non seguono il tema, come sui pulsanti nav.
const onTint: TextStyle = { color: '#d8d8d8' }

// Riquadro della Home. Con onPress si può toccare: il tasso per gli admin, Offerte e Richieste per tutti.
function Tile({ onPress, short, tint, children }: { onPress?: () => void; short: boolean; tint?: string; children: ReactNode }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined}
      style={({ pressed }) => [{ flex: 1 }, pressed && { opacity: 0.8 }]}>
      <Card style={[{ flex: 1, padding: short ? 10 : 12 }, !!tint && { backgroundColor: tint }]}>{children}</Card>
    </Pressable>
  )
}

// Una riga di riquadri larghi e alti uguali.
const tileRow = (tiles: Record<TileKey, ReactNode>, keys: TileKey[]) => (
  <View style={s.tileRow}>
    {keys.map((k) => <View key={k} style={s.tileCell}>{tiles[k]}</View>)}
  </View>
)

// Home: dati della Banca Centrale Panera, statistiche di PanEx e articoli degli admin.
export default function Home() {
  const { username, isAdmin } = useSession()
  const toast = useToast()
  const t = useTheme()
  const router = useRouter()
  const { width } = useWindowDimensions()
  const oneRow = width >= ONE_ROW_WIDTH
  const short = width < SHORT_LABEL_WIDTH
  const [stats, setStats] = useState<Stats | null>(null)
  const [articles, setArticles] = useState<Article[]>([])
  const [error, setError] = useState('')
  const [writing, setWriting] = useState(false)
  const [editingArticle, setEditingArticle] = useState<Article | null>(null)
  const [editingBcp, setEditingBcp] = useState(false)
  const [deleting, setDeleting] = useState<Article | null>(null)
  const [delBusy, setDelBusy] = useState(false)
  const [delErr, setDelErr] = useState('')
  const [check, setCheck] = useState<ReserveCheck | null>(null)

  const load = useCallback(async () => {
    const since = new Date(Date.now() - NEW_WINDOW_MS).toISOString()
    // Solo il conteggio, senza scaricare le righe: head e count 'exact'.
    const openCount = (kind: 'offer' | 'request') => supabase.from('listings')
      .select('id', { count: 'exact', head: true }).eq('kind', kind).eq('status', 'open')
    const [settings, exch, arts, offers, requests, newOffers, newRequests] = await Promise.all([
      supabase.from('settings').select('key, value::text'),
      supabase.rpc('exchange_stats'),
      supabase.from('articles').select('id, title, body, created_at, updated_at, profiles:profiles!articles_author_id_fkey(username)').order('created_at', { ascending: false }),
      openCount('offer'),
      openCount('request'),
      openCount('offer').gte('created_at', since),
      openCount('request').gte('created_at', since),
    ])
    const failure = settings.error ?? exch.error ?? arts.error
      ?? offers.error ?? requests.error ?? newOffers.error ?? newRequests.error
    if (failure) return setError(failure.message)
    setError('')
    const map = Object.fromEntries((settings.data ?? []).map((r) => [r.key, r.value as string]))
    const e = (exch.data ?? {}) as { orders?: number; volume?: number | string }
    setStats({
      rate: map.bcp_rate ?? '0', reserve: Number(map.total_reserve ?? 0),
      exchanges: e.orders ?? 0, volume: money(e.volume ?? '0'),
      offers: offers.count ?? 0, requests: requests.count ?? 0,
      newOffers: newOffers.count ?? 0, newRequests: newRequests.count ?? 0,
    })
    setArticles((arts.data ?? []) as unknown as Article[])
  }, [])

  useFocusEffect(useCallback(() => { load() }, [load]))

  async function removeArticle() {
    if (!deleting) return
    setDelBusy(true)
    setDelErr('')
    const { error } = await supabase.rpc('delete_article', { p_article_id: deleting.id })
    setDelBusy(false)
    if (error) return setDelErr(error.message)
    setDeleting(null)
    toast('Articolo eliminato.')
    load()
  }

  const tiles: Record<TileKey, ReactNode> | null = stats && {
    rate: (
      <Tile short={short} onPress={isAdmin ? () => setEditingBcp(true) : undefined}>
        <Txt variant="muted">Tasso di cambio</Txt>
        <View style={{ marginTop: 6, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          <Txt variant="price" style={{ fontSize: 28, lineHeight: 32 }}>1</Txt>
          <View style={{ filter: 'drop-shadow(0 0 8px rgba(94, 207, 255, 0.6))' }}>
            <Image source={require('@/assets/images/diamond.png')} style={{ width: 35, height: 35 }}
              contentFit="contain" accessibilityLabel="Diamante" />
          </View>
          <Amount variant="price" style={{ fontSize: 28, lineHeight: 32 }}>= {fmt(stats.rate)}</Amount>
        </View>
        {isAdmin && <Txt variant="muted" style={{ textDecorationLine: 'underline' }}>Modifica</Txt>}
      </Tile>
    ),
    reserve: (
      <Tile short={short}>
        <Txt variant="muted">Riserva totale</Txt>
        <View style={s.row}>
          <Txt style={big('#5ecfff', 'rgba(94, 207, 255, 0.75)')}>{fmt(stats.reserve)}</Txt>
          <View style={{ filter: 'drop-shadow(0 0 8px rgba(94, 207, 255, 0.6))' }}>
            <Image source={require('@/assets/images/diamond.png')} style={s.itemIcon} contentFit="contain" />
          </View>
        </View>
        <Txt variant="muted">diamanti</Txt>
      </Tile>
    ),
    offers: (
      <Tile short={short} tint={OFFERS_TINT} onPress={() => router.navigate('/offerte')}>
        <Txt variant="muted" style={onTint}>{short ? 'Offerte' : 'Offerte attive'}</Txt>
        <Txt style={big('#7ed348', 'rgba(126, 211, 72, 0.75)')}>{fmt(stats.offers)}</Txt>
        <Txt variant="muted" style={onTint}>+{fmt(stats.newOffers)} oggi</Txt>
      </Tile>
    ),
    requests: (
      <Tile short={short} tint={REQUESTS_TINT} onPress={() => router.navigate('/richieste')}>
        <Txt variant="muted" style={onTint}>{short ? 'Richieste' : 'Richieste attive'}</Txt>
        <Txt style={big('#f2b705', 'rgba(242, 183, 5, 0.75)')}>{fmt(stats.requests)}</Txt>
        <Txt variant="muted" style={onTint}>+{fmt(stats.newRequests)} oggi</Txt>
      </Tile>
    ),
    exchanges: (
      <Tile short={short}>
        <Txt variant="muted">{short ? 'Scambi' : 'Scambi totali'}</Txt>
        <Txt style={big('#ff1a1a', 'rgba(255, 0, 0, 0.75)')}>{fmt(stats.exchanges)}</Txt>
        <Amount variant="muted" after={short ? undefined : 'scambiati'}>{fmt(stats.volume)}</Amount>
      </Tile>
    ),
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={pageContent}>
        <TopNav />
        <Txt variant="muted">Benvenuto{username ? `, ${username}` : ''}. Qui trovi i dati della Banca Centrale Panera e le novità.</Txt>
        {!!error && <Txt variant="error">{error}</Txt>}
        {tiles && (oneRow
          ? tileRow(tiles, ['rate', 'reserve', 'offers', 'requests', 'exchanges'])
          : <View>{tileRow(tiles, ['rate', 'reserve'])}{tileRow(tiles, ['exchanges', 'offers', 'requests'])}</View>)}

        <View style={[s.row, { justifyContent: 'space-between', marginTop: 8 }]}>
          <Txt variant="title">Articoli</Txt>
          {isAdmin && <Btn title="+ Nuovo articolo" onPress={() => setWriting(true)} />}
        </View>
        {articles.length === 0 && <Txt variant="muted">Nessun articolo pubblicato.</Txt>}
        {articles.map((a) => (
          <Card key={a.id} style={{ gap: 6 }}>
            <View style={s.row}>
              <Image source={require('@/assets/images/enchanted_book.png')} style={s.itemIcon} contentFit="contain" />
              <Txt variant="title" style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: 22 }}>{a.title}</Txt>
            </View>
            {a.updated_at && <Txt variant="muted">modificato il {fmtDate(a.updated_at)}</Txt>}
            <Txt variant="muted">di {a.profiles?.username ?? '?'} · {fmtDate(a.created_at)}</Txt>
            <Txt style={{ marginTop: 4 }}>{a.body}</Txt>
            {isAdmin && (
              <View style={[s.row, { marginTop: 6 }]}>
                <Btn title="Modifica" variant="alt" onPress={() => setEditingArticle(a)} />
                <Btn title="Elimina" variant="danger" onPress={() => { setDelErr(''); setDeleting(a) }} />
              </View>
            )}
          </Card>
        ))}
      </ScrollView>

      {writing && <ArticleDialog onClose={() => setWriting(false)} onDone={(m) => { setWriting(false); toast(m); load() }} />}
      {editingArticle && <ArticleDialog key={editingArticle.id} article={editingArticle} onClose={() => setEditingArticle(null)}
        onDone={(m) => { setEditingArticle(null); toast(m); load() }} />}
      {editingBcp && stats && (
        <BcpDialog rate={stats.rate} onClose={() => setEditingBcp(false)}
          onDone={(m, result) => { setEditingBcp(false); toast(m); setCheck(result); load() }} />
      )}
      {check && <ReserveCheckDialog check={check} onClose={() => setCheck(null)} />}
      {deleting && (
        <ConfirmDialog title="Eliminare l'articolo?" danger confirmLabel="Elimina" busy={delBusy} error={delErr}
          text={`"${deleting.title}" sparirà per tutti gli utenti.`} onConfirm={removeArticle} onClose={() => setDeleting(null)} />
      )}
    </View>
  )
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  itemIcon: { width: 32, height: 32 },
  tileRow: { flexDirection: 'row', marginHorizontal: -8 },
  tileCell: { flex: 1, padding: 8 },
})