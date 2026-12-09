import { useState, useEffect, useRef } from 'react'
import {
  View, Text, FlatList, TextInput, TouchableOpacity,
  StyleSheet, RefreshControl, ActivityIndicator, ScrollView,
  Dimensions, Image, Modal, AppState, Linking, Platform,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { router } from 'expo-router'
import { useQuery } from '@tanstack/react-query'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { api } from '../../src/api/client'
import { colors } from '../../src/theme/colors'
import { relevo, LABIO_NEUTRO } from '../../src/theme/relevo'
import { useTheme } from '../../src/theme/theme'
import { Store, Category } from '../../src/types'
import { useAuthStore } from '../../src/stores/auth.store'
import { useFavoritesStore } from '../../src/stores/favorites.store'
import { useLocationStore } from '../../src/stores/location.store'
import { ProductRail } from '../../src/components/ProductRail'
import { AdCarousel } from '../../src/components/AdCarousel'
import { Relevo } from '../../src/components/Relevo'
import { brl } from '../../src/utils/money'

const SLOGAN = 'Entrega na sua casa'

// O pedido de permissão/GPS aparece uma vez por abertura do app (não a cada
// volta para a home). Depois disso, só quando o cliente toca em "Ativar".
let pediuLocalNestaAbertura = false

async function fetchUnreadCount(): Promise<number> {
  try {
    const { data } = await api.get<{ count: number }>('/notifications/unread-count')
    return data.count
  } catch {
    return 0
  }
}

const { width: SCREEN_WIDTH } = Dimensions.get('window')
const H_PAD = 16
const GRID_GAP = 12
// Feed é focado em ITENS: grade de produtos (2 no celular, 3 no tablet).
const PRODUCT_COLS = SCREEN_WIDTH >= 600 ? 3 : 2
const CARD_W = Math.floor((SCREEN_WIDTH - H_PAD * 2 - GRID_GAP * (PRODUCT_COLS - 1)) / PRODUCT_COLS)

type IoniconName = React.ComponentProps<typeof Ionicons>['name']

interface FeedProduct {
  id: string
  name: string
  imageUrl?: string | null
  displayPrice: number | null
  store: { id: string; name: string; logoUrl?: string | null; isOpen: boolean; prepTimeMin: number; rating?: number | null; reviewCount?: number }
}

interface FeedFilters { sort?: string; minPrice?: string; maxPrice?: string; minRating?: string }

async function fetchProducts(categoryId?: string, search?: string, filters?: FeedFilters, coords?: { lat: number; lng: number }) {
  const params: Record<string, string> = { limit: '60' }
  // Com a localização, a API só devolve produto de loja que entrega onde o cliente está.
  if (coords) { params.userLat = String(coords.lat); params.userLng = String(coords.lng) }
  if (categoryId) params.categoryId = categoryId
  if (search) params.search = search
  if (filters?.sort) params.sort = filters.sort
  if (filters?.minPrice) params.minPrice = filters.minPrice
  if (filters?.maxPrice) params.maxPrice = filters.maxPrice
  if (filters?.minRating) params.minRating = filters.minRating
  const { data } = await api.get<FeedProduct[]>('/products', { params })
  return data
}

const SORT_OPTIONS: { value?: string; label: string }[] = [
  { value: undefined, label: 'Relevância' },
  { value: 'rating', label: 'Melhor avaliação' },
  { value: 'price_asc', label: 'Menor preço' },
  { value: 'price_desc', label: 'Maior preço' },
]
const RATING_OPTIONS: { value?: number; label: string }[] = [
  { value: undefined, label: 'Todas' },
  { value: 4, label: '4+' },
  { value: 4.5, label: '4.5+' },
]

async function fetchStores(categoryId?: string, userLat?: number, userLng?: number) {
  const params: Record<string, string> = {}
  if (categoryId) params.categoryId = categoryId
  if (userLat !== undefined) params.userLat = String(userLat)
  if (userLng !== undefined) params.userLng = String(userLng)
  const { data } = await api.get<Store[]>('/stores', { params })
  return data
}

async function fetchCategories() {
  const { data } = await api.get<Category[]>('/stores/categories')
  return data
}

export default function HomeScreen() {
  const { colors: tc } = useTheme()
  const [selectedCategory, setSelectedCategory] = useState<string | undefined>()
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [onlyOpen, setOnlyOpen] = useState(false)
  // Filtros avançados (preço/avaliação/ordenação)
  const [sort, setSort] = useState<string | undefined>()
  const [minPrice, setMinPrice] = useState('')
  const [maxPrice, setMaxPrice] = useState('')
  const [minRating, setMinRating] = useState<number | undefined>()
  const [showFilters, setShowFilters] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const local = useLocationStore()
  const userCoords = local.situacao === 'ok' ? local.coords : undefined
  const user = useAuthStore((s) => s.user)
  const loadFavorites = useFavoritesStore(s => s.load)
  const insets = useSafeAreaInsets()

  // Localização atual: mostra as lojas que entregam onde o cliente ESTÁ (não a
  // cidade do cadastro). Pede ao abrir o app e relê ao voltar para ele, porque
  // a pessoa pode ter viajado ou ligado o GPS nas configurações.
  useEffect(() => {
    const pedir = !pediuLocalNestaAbertura
    pediuLocalNestaAbertura = true
    useLocationStore.getState().atualizar({ pedir })
    const sub = AppState.addEventListener('change', (estado) => {
      if (estado === 'active') useLocationStore.getState().atualizar({ forcar: true })
    })
    return () => sub.remove()
  }, [])

  function ativarLocalizacao() {
    // Recusou de vez ("não perguntar de novo"): o sistema só libera nas configurações.
    if (local.situacao === 'negada' && !local.podePedir) {
      Linking.openSettings()
      return
    }
    // iOS não tem o aviso de ligar o GPS dentro do app.
    if (local.situacao === 'gps-desligado' && Platform.OS === 'ios') {
      Linking.openSettings()
      return
    }
    local.atualizar({ pedir: true, forcar: true })
  }

  const semLocal = local.situacao === 'negada' || local.situacao === 'gps-desligado'
  const cidadeAgora = local.situacao === 'ok' && local.cidade
    ? `${local.cidade}${local.uf ? `, ${local.uf}` : ''}`
    : `${user?.city ?? 'Vilhena'}, ${user?.state ?? 'RO'}`

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => setDebouncedSearch(search.trim()), 400)
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current) }
  }, [search])

  const { data: categories } = useQuery({ queryKey: ['categories'], queryFn: fetchCategories })

  const { data: products = [], isLoading, isFetching, refetch, isRefetching } = useQuery({
    queryKey: ['products-feed', selectedCategory, debouncedSearch, sort, minPrice, maxPrice, minRating, userCoords?.lat, userCoords?.lng],
    queryFn: () => fetchProducts(selectedCategory, debouncedSearch || undefined, {
      sort,
      minPrice: minPrice || undefined,
      maxPrice: maxPrice || undefined,
      minRating: minRating != null ? String(minRating) : undefined,
    }, userCoords),
  })

  // Alguma loja entrega onde o cliente está? (sem filtro de categoria/busca)
  const { data: lojasDaArea } = useQuery({
    queryKey: ['stores-area', userCoords?.lat, userCoords?.lng],
    queryFn: () => fetchStores(undefined, userCoords?.lat, userCoords?.lng),
    enabled: !!userCoords,
  })
  const foraDaArea = !!userCoords && !!lojasDaArea && lojasDaArea.length === 0

  // Quantos filtros avançados estão ativos (badge no botão)
  const filtersActive = (sort ? 1 : 0) + (minPrice ? 1 : 0) + (maxPrice ? 1 : 0) + (minRating != null ? 1 : 0)
  function clearFilters() { setSort(undefined); setMinPrice(''); setMaxPrice(''); setMinRating(undefined) }

  const { data: stores = [] } = useQuery({
    queryKey: ['stores-strip', selectedCategory, userCoords?.lat, userCoords?.lng],
    queryFn: () => fetchStores(selectedCategory, userCoords?.lat, userCoords?.lng),
  })

  const { data: unreadCount = 0 } = useQuery({
    queryKey: ['notif-unread'],
    queryFn: fetchUnreadCount,
    refetchInterval: (query) => {
      const count = query.state.data as number | undefined
      return count && count > 0 ? 30_000 : 120_000
    },
    staleTime: 25_000,
    enabled: !!user,
  })

  useEffect(() => { if (user) loadFavorites() }, [user?.id])

  const isSearching = debouncedSearch.length > 0
  const feed = onlyOpen ? products.filter(p => p.store.isOpen) : products
  const openStores = stores.filter(s => s.isOpen)
  const firstName = user?.name?.split(' ')[0]

  const activeCat = categories?.find(c => c.id === selectedCategory)

  const ListHeader = (
    <View>
      {/* Anúncios pagos — topo da home, fora da busca. Some quando não há nada. */}
      {!isSearching && !selectedCategory && <AdCarousel />}

      {/* Faixa de LOJAS — secundária (o foco é item). Some na busca. */}
      {!isSearching && stores.length > 0 && (
        <View style={styles.storesStrip}>
          <View style={styles.stripHeader}>
            <Text style={styles.stripTitle}>Lojas</Text>
            <Text style={styles.stripSub}>{openStores.length} aberta{openStores.length !== 1 ? 's' : ''}</Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.stripScroll}>
            {stores.map(s => (
              <TouchableOpacity
                key={s.id}
                style={styles.storeChip}
                activeOpacity={0.85}
                onPress={() => router.push(`/store/${s.id}`)}
              >
                <View style={styles.storeLogoWrap}>
                  {s.logoUrl
                    ? <Image source={{ uri: s.logoUrl }} style={styles.storeLogo} resizeMode="cover" />
                    : <View style={styles.storeLogoFallback}><Ionicons name="storefront" size={22} color={colors.primary} /></View>}
                  <View style={[styles.storeDot, { backgroundColor: s.isOpen ? '#22C55E' : '#9CA3AF' }]} />
                </View>
                <Text style={styles.storeChipName} numberOfLines={1}>{s.name}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Ofertas e Destaques — escondidos durante a busca, que tem foco próprio.
          Cada trilho some sozinho quando não tem conteúdo. */}
      {!isSearching && !selectedCategory && (
        <>
          <ProductRail
            coords={userCoords}
            rota="/products/offers"
            chave="offers"
            titulo="Ofertas Imperdíveis"
            subtitulo="Preço baixou, aproveite enquanto dura"
            icone="pricetag"
          />
          <ProductRail
            coords={userCoords}
            rota="/products/highlights"
            chave="highlights"
            titulo="Destaques da Semana"
            subtitulo="O que mais saiu nos últimos 7 dias"
            icone="sparkles"
          />
        </>
      )}

      {/* Título do feed de ITENS */}
      <View style={styles.feedHeader}>
        {isSearching ? (
          <View style={styles.feedTitleRow}>
            <Text style={styles.feedTitle}>Resultados para </Text>
            <Text style={[styles.feedTitle, { color: colors.primary }]} numberOfLines={1}>"{debouncedSearch}"</Text>
            {isFetching && <ActivityIndicator size="small" color={colors.primary} style={{ marginLeft: 6 }} />}
          </View>
        ) : (
          <>
            <View>
              <Text style={styles.feedTitle}>{activeCat ? activeCat.name : 'Todos os itens'}</Text>
              <Text style={styles.feedSub}>{activeCat ? 'Itens desta categoria' : 'Tudo que as lojas perto de você estão vendendo'}</Text>
            </View>
            <View style={styles.countBadge}><Text style={styles.countText}>{feed.length}</Text></View>
          </>
        )}
      </View>
    </View>
  )

  return (
    <View style={[styles.container, { backgroundColor: tc.bg2 }]}>
      {/* ── Top bar (marca + slogan + busca) ── */}
      <View style={[styles.topBar, { paddingTop: insets.top + 12 }]}>
        <View style={styles.topDecor1} />
        <View style={styles.topDecor2} />

        <View style={styles.topBarInner}>
          <View style={{ flex: 1 }}>
            <Text style={styles.brand}>Tá Barato</Text>
            <View style={styles.sloganRow}>
              <Ionicons name="bicycle" size={13} color="rgba(255,255,255,0.9)" />
              <Text style={styles.slogan}>{SLOGAN}</Text>
            </View>
          </View>
          <View style={styles.topBarActions}>
            <TouchableOpacity style={styles.bellBtn} onPress={() => router.push('/notifications')} activeOpacity={0.8}>
              <Ionicons name="notifications-outline" size={20} color="#fff" />
              {unreadCount > 0 && (
                <View style={styles.bellBadge}>
                  <Text style={styles.bellBadgeText}>{unreadCount > 9 ? '9+' : unreadCount}</Text>
                </View>
              )}
            </TouchableOpacity>
            <TouchableOpacity style={styles.avatarCircle} onPress={() => router.push('/(tabs)/profile')} activeOpacity={0.85}>
              <Text style={styles.avatarText}>{(firstName?.[0] ?? 'V').toUpperCase()}</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Saudação + local */}
        <TouchableOpacity style={styles.locationRow} onPress={ativarLocalizacao} activeOpacity={0.7} hitSlop={6}>
          <Ionicons name={semLocal ? 'location-outline' : 'location-sharp'} size={12} color="rgba(255,255,255,0.8)" />
          <Text style={styles.locationText} numberOfLines={1}>
            {firstName ? `Olá, ${firstName} · ` : ''}{cidadeAgora}
          </Text>
          {local.situacao === 'buscando' && <ActivityIndicator size="small" color="rgba(255,255,255,0.8)" style={{ transform: [{ scale: 0.6 }] }} />}
        </TouchableOpacity>

        {semLocal && (
          <TouchableOpacity style={styles.localAviso} onPress={ativarLocalizacao} activeOpacity={0.85}>
            <Ionicons name="navigate-circle" size={20} color={colors.primary} />
            <Text style={styles.localAvisoTexto}>
              {local.situacao === 'gps-desligado'
                ? 'A localização do celular está desligada. Ligue para ver as lojas que entregam onde você está.'
                : 'Ative a localização para ver as lojas que entregam onde você está.'}
            </Text>
            <Text style={styles.localAvisoBtn}>Ativar</Text>
          </TouchableOpacity>
        )}

        <View style={styles.searchBar}>
          <Ionicons name="search-outline" size={17} color={colors.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder="O que você procura hoje?"
            placeholderTextColor={colors.textLight}
            value={search}
            onChangeText={setSearch}
            returnKeyType="search"
          />
          {search.length > 0 && (
            <TouchableOpacity onPress={() => setSearch('')}>
              <Ionicons name="close-circle" size={18} color={colors.textLight} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* ── Categorias + filtro (barra branca) ── */}
      <View style={[styles.catBar, { backgroundColor: tc.card, borderBottomColor: tc.border }]}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.catScroll} style={{ flex: 1 }}>
          <TouchableOpacity
            style={[styles.openChip, onlyOpen && styles.openChipActive]}
            onPress={() => setOnlyOpen(v => !v)}
            activeOpacity={0.8}
          >
            <View style={[styles.openDot, { backgroundColor: onlyOpen ? '#fff' : '#22C55E' }]} />
            <Text style={[styles.catText, onlyOpen && styles.catTextActive]}>Abertas</Text>
          </TouchableOpacity>

          {[{ id: '', name: 'Tudo', icon: 'apps-outline' }, ...(categories ?? [])].map((c) => {
            const active = selectedCategory === (c.id || undefined)
            return (
              <TouchableOpacity
                key={c.id || 'all'}
                style={[styles.catChip, active && styles.catChipActive]}
                onPress={() => setSelectedCategory(c.id || undefined)}
                activeOpacity={0.8}
              >
                <Ionicons
                  name={((c as any).icon || 'pricetag-outline') as IoniconName}
                  size={13}
                  color={active ? '#fff' : colors.textMuted}
                />
                <Text style={[styles.catText, active && styles.catTextActive]}>{c.name}</Text>
              </TouchableOpacity>
            )
          })}
        </ScrollView>

        {/* Botão de filtros avançados */}
        <TouchableOpacity
          style={[styles.filterBtn, filtersActive > 0 && styles.filterBtnActive]}
          onPress={() => setShowFilters(true)}
          activeOpacity={0.8}
        >
          <Ionicons name="options-outline" size={18} color={filtersActive > 0 ? '#fff' : colors.textMuted} />
          {filtersActive > 0 && (
            <View style={styles.filterBadge}><Text style={styles.filterBadgeText}>{filtersActive}</Text></View>
          )}
        </TouchableOpacity>
      </View>

      {foraDaArea ? (
        // Nenhuma loja entrega onde o cliente está: não mostra produto de outra cidade.
        <ScrollView
          contentContainerStyle={styles.foraArea}
          refreshControl={<RefreshControl refreshing={false} onRefresh={() => local.atualizar({ forcar: true })} tintColor={colors.primary} />}
        >
          <View style={styles.emptyIconWrap}>
            <Ionicons name="map-outline" size={38} color={colors.primary} />
          </View>
          <Text style={styles.foraAreaTitulo}>
            {local.cidade ? `Ainda não temos lojas cadastradas em ${local.cidade}` : 'Ainda não temos lojas cadastradas onde você está'}
          </Text>
          <Text style={styles.foraAreaTexto}>
            O Tá Barato mostra só as lojas que entregam na sua região. Quando chegarmos aí, elas aparecem nesta tela.
          </Text>
          <TouchableOpacity style={styles.foraAreaBtn} onPress={() => local.atualizar({ pedir: true, forcar: true })} activeOpacity={0.85}>
            <Ionicons name="locate" size={16} color={colors.primary} />
            <Text style={styles.foraAreaBtnTexto}>Atualizar minha localização</Text>
          </TouchableOpacity>
        </ScrollView>
      ) : isLoading ? (
        <ActivityIndicator style={{ marginTop: 60 }} color={colors.primary} size="large" />
      ) : (
        <FlatList
          data={feed}
          key={PRODUCT_COLS}
          numColumns={PRODUCT_COLS}
          columnWrapperStyle={styles.gridRow}
          keyExtractor={(p) => p.id}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
          ListHeaderComponent={ListHeader}
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={colors.primary} />}
          ListEmptyComponent={
            <View style={styles.empty}>
              <View style={styles.emptyIconWrap}>
                <Ionicons name="cube-outline" size={38} color={colors.primary} />
              </View>
              <Text style={styles.emptyTitle}>Nenhum item encontrado</Text>
              <Text style={styles.emptySub}>Tente outra categoria ou busca</Text>
            </View>
          }
          renderItem={({ item }) => <ProductCard product={item} />}
        />
      )}

      {/* ── Modal de filtros ── */}
      <Modal visible={showFilters} transparent animationType="slide" statusBarTranslucent onRequestClose={() => setShowFilters(false)}>
        <View style={styles.fOverlay}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setShowFilters(false)} />
          <View style={[styles.fSheet, { paddingBottom: insets.bottom + 20 }]}>
            <View style={styles.fHandle} />
            <View style={styles.fHeaderRow}>
              <Text style={styles.fTitle}>Filtros</Text>
              {filtersActive > 0 && (
                <TouchableOpacity onPress={clearFilters}><Text style={styles.fClear}>Limpar</Text></TouchableOpacity>
              )}
            </View>

            {/* Ordenar */}
            <Text style={styles.fLabel}>Ordenar por</Text>
            <View style={styles.fChipsWrap}>
              {SORT_OPTIONS.map(o => {
                const active = sort === o.value
                return (
                  <TouchableOpacity key={o.label} style={[styles.fChip, active && styles.fChipActive]} onPress={() => setSort(o.value)} activeOpacity={0.8}>
                    <Text style={[styles.fChipText, active && styles.fChipTextActive]}>{o.label}</Text>
                  </TouchableOpacity>
                )
              })}
            </View>

            {/* Preço */}
            <Text style={styles.fLabel}>Faixa de preço (R$)</Text>
            <View style={styles.fPriceRow}>
              <TextInput
                style={styles.fPriceInput} value={minPrice} onChangeText={t => setMinPrice(t.replace(/[^\d.]/g, ''))}
                keyboardType="numeric" placeholder="Mín" placeholderTextColor={colors.textLight}
              />
              <Text style={styles.fPriceDash}>até</Text>
              <TextInput
                style={styles.fPriceInput} value={maxPrice} onChangeText={t => setMaxPrice(t.replace(/[^\d.]/g, ''))}
                keyboardType="numeric" placeholder="Máx" placeholderTextColor={colors.textLight}
              />
            </View>

            {/* Avaliação */}
            <Text style={styles.fLabel}>Avaliação da loja</Text>
            <View style={styles.fChipsWrap}>
              {RATING_OPTIONS.map(o => {
                const active = minRating === o.value
                return (
                  <TouchableOpacity key={o.label} style={[styles.fChip, active && styles.fChipActive]} onPress={() => setMinRating(o.value)} activeOpacity={0.8}>
                    {o.value != null && <Ionicons name="star" size={12} color={active ? '#fff' : '#F59E0B'} />}
                    <Text style={[styles.fChipText, active && styles.fChipTextActive]}>{o.label}</Text>
                  </TouchableOpacity>
                )
              })}
            </View>

            <Relevo style={styles.fApplyBtn} onPress={() => setShowFilters(false)}>
              <Text style={styles.fApplyText}>Ver {feed.length} {feed.length === 1 ? 'item' : 'itens'}</Text>
            </Relevo>
          </View>
        </View>
      </Modal>
    </View>
  )
}

function ProductCard({ product }: { product: FeedProduct }) {
  const closed = !product.store.isOpen
  return (
    <TouchableOpacity
      style={[styles.card, { width: CARD_W }]}
      activeOpacity={0.9}
      onPress={() => router.push(`/store/${product.store.id}`)}
    >
      <View style={styles.cardImgWrap}>
        {product.imageUrl ? (
          <Image source={{ uri: product.imageUrl }} style={styles.cardImg} resizeMode="cover" />
        ) : (
          <View style={styles.cardImgFallback}>
            <Ionicons name="cube-outline" size={34} color={colors.primary} />
          </View>
        )}
        {product.store.rating != null && (
          <View style={styles.ratingBadge}>
            <Ionicons name="star" size={10} color="#F59E0B" />
            <Text style={styles.ratingBadgeText}>{Number(product.store.rating).toFixed(1)}</Text>
          </View>
        )}
        <View style={styles.storeTag}>
          <View style={[styles.storeTagDot, { backgroundColor: closed ? '#9CA3AF' : '#4ADE80' }]} />
          <Text style={styles.storeTagText} numberOfLines={1}>{product.store.name}</Text>
        </View>
      </View>

      <View style={styles.cardBody}>
        <Text style={styles.cardName} numberOfLines={2}>{product.name}</Text>
        <View style={styles.cardBottom}>
          <Text style={styles.cardPrice}>
            {product.displayPrice != null ? `${brl(Number(product.displayPrice))}` : 'Ver preços'}
          </Text>
          <View style={styles.addBtn}>
            <Ionicons name="add" size={17} color="#fff" />
          </View>
        </View>
      </View>
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F5F5' },

  // ── Top bar ──
  topBar: {
    backgroundColor: colors.primary,
    paddingBottom: 16,
    paddingHorizontal: H_PAD,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
    overflow: 'hidden',
    shadowColor: colors.primaryDark,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.28, shadowRadius: 10, elevation: 8,
  },
  topDecor1: {
    position: 'absolute', width: 180, height: 180, borderRadius: 90,
    backgroundColor: 'rgba(255,255,255,0.08)', top: -70, right: -50,
  },
  topDecor2: {
    position: 'absolute', width: 90, height: 90, borderRadius: 45,
    backgroundColor: 'rgba(255,255,255,0.06)', bottom: 10, left: -30,
  },
  topBarInner: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
  brand: { fontSize: 24, fontWeight: '900', color: '#fff', letterSpacing: -0.6 },
  sloganRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 },
  slogan: { fontSize: 13, fontWeight: '700', color: 'rgba(255,255,255,0.92)', letterSpacing: 0.2 },

  topBarActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  bellBtn: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.22)',
    borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.4)',
    alignItems: 'center', justifyContent: 'center', position: 'relative',
  },
  bellBadge: {
    position: 'absolute', top: -3, right: -3,
    backgroundColor: '#EF4444', borderRadius: 8,
    minWidth: 16, height: 16, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 3, borderWidth: 1.5, borderColor: '#fff',
  },
  bellBadgeText: { color: '#fff', fontSize: 9, fontWeight: '800' },
  avatarCircle: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.22)',
    borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.4)',
    alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { fontSize: 16, fontWeight: '800', color: '#fff' },

  locationRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 10, marginBottom: 12 },
  locationText: { fontSize: 12, color: 'rgba(255,255,255,0.82)', fontWeight: '600', flexShrink: 1 },
  localAviso: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: '#fff', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10,
    marginTop: -4, marginBottom: 12,
  },
  localAvisoTexto: { flex: 1, fontSize: 12.5, fontWeight: '700', color: '#1A0A00', lineHeight: 17 },
  localAvisoBtn: { fontSize: 13, fontWeight: '900', color: colors.primary },
  foraArea: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, paddingVertical: 48, gap: 10 },
  foraAreaTitulo: { fontSize: 18, fontWeight: '800', color: '#1A0A00', textAlign: 'center', marginTop: 6 },
  foraAreaTexto: { fontSize: 14, color: '#6B5A50', textAlign: 'center', lineHeight: 20 },
  foraAreaBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10,
    paddingHorizontal: 18, paddingVertical: 12, borderRadius: 14,
    backgroundColor: '#FFF0EB', borderWidth: 1, borderColor: '#FFD4BA',
  },
  foraAreaBtnTexto: { fontSize: 14, fontWeight: '800', color: colors.primary },

  searchBar: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: '#fff', borderRadius: 14,
    paddingHorizontal: 12, height: 46, gap: 8,
  },
  searchInput: { flex: 1, fontSize: 14, color: colors.text, paddingVertical: 0 },

  // ── Categorias ──
  catBar: { borderBottomWidth: 1, flexGrow: 0, flexDirection: 'row', alignItems: 'center' },
  filterBtn: {
    width: 44, height: 40, marginRight: 10, marginLeft: 2, borderRadius: 12,
    borderWidth: 1.5, borderColor: '#E8E0D8', backgroundColor: '#fff',
    borderBottomWidth: 3, borderBottomColor: LABIO_NEUTRO,
    alignItems: 'center', justifyContent: 'center', position: 'relative',
  },
  filterBtnActive: { ...relevo.chipAtivo },
  filterBadge: {
    position: 'absolute', top: -5, right: -5, backgroundColor: '#EF4444',
    minWidth: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: 3, borderWidth: 1.5, borderColor: '#fff',
  },
  filterBadgeText: { color: '#fff', fontSize: 9, fontWeight: '800' },

  // ── Modal de filtros ──
  fOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  fSheet: {
    backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24,
    paddingHorizontal: 20, paddingTop: 10,
  },
  fHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: '#E0D8D2', alignSelf: 'center', marginBottom: 14 },
  fHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  fTitle: { fontSize: 19, fontWeight: '900', color: colors.text },
  fClear: { fontSize: 14, fontWeight: '700', color: colors.primary },
  fLabel: { fontSize: 13, fontWeight: '800', color: colors.textMuted, marginTop: 16, marginBottom: 10 },
  fChipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  fChip: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20,
    borderWidth: 1.5, borderColor: '#E8E0D8', backgroundColor: '#fff',
    borderBottomWidth: 3, borderBottomColor: LABIO_NEUTRO,
  },
  fChipActive: { ...relevo.chipAtivo },
  fChipText: { fontSize: 13, fontWeight: '700', color: colors.textMuted },
  fChipTextActive: { color: '#fff' },
  fPriceRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  fPriceInput: {
    flex: 1, height: 46, borderRadius: 12, borderWidth: 1.5, borderColor: '#E8E0D8',
    paddingHorizontal: 14, fontSize: 15, fontWeight: '600', color: colors.text, backgroundColor: '#FAFAFA',
  },
  fPriceDash: { fontSize: 13, fontWeight: '600', color: colors.textMuted },
  fApplyBtn: {
    ...relevo.botao,
    marginTop: 24, height: 52, borderRadius: 14,
    alignItems: 'center', justifyContent: 'center',
  },
  fApplyText: { fontSize: 16, fontWeight: '800', color: '#fff' },

  // ── Rating badge no card ──
  ratingBadge: {
    position: 'absolute', top: 6, right: 6, flexDirection: 'row', alignItems: 'center', gap: 3,
    backgroundColor: 'rgba(255,255,255,0.95)', borderRadius: 9, paddingHorizontal: 6, paddingVertical: 3,
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.15, shadowRadius: 3, elevation: 2,
  },
  ratingBadgeText: { fontSize: 10, fontWeight: '800', color: '#1A0A00' },
  catScroll: { paddingHorizontal: 16, paddingVertical: 10, gap: 8, alignItems: 'center' },
  openChip: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20,
    borderWidth: 1.5, borderColor: '#E8E0D8', backgroundColor: '#fff',
    borderBottomWidth: 3, borderBottomColor: LABIO_NEUTRO,
  },
  openChipActive: { backgroundColor: '#16A34A', borderColor: '#16A34A', borderBottomColor: '#15803D' },
  openDot: { width: 7, height: 7, borderRadius: 4 },
  catChip: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 13, paddingVertical: 8, borderRadius: 20,
    backgroundColor: '#fff', borderWidth: 1.5, borderColor: '#E8E0D8',
    borderBottomWidth: 3, borderBottomColor: LABIO_NEUTRO,
  },
  catChipActive: { ...relevo.chipAtivo },
  catText: { fontSize: 13, color: colors.textMuted, fontWeight: '700' },
  catTextActive: { color: '#fff' },

  // ── Faixa de lojas (secundária) ──
  storesStrip: { paddingTop: 16, paddingBottom: 6 },
  stripHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 2, marginBottom: 10 },
  stripTitle: { fontSize: 15, fontWeight: '800', color: colors.text },
  stripSub: { fontSize: 12, color: '#9A8880', fontWeight: '600' },
  stripScroll: { gap: 14, paddingRight: 8, paddingBottom: 2 },
  storeChip: { width: 64, alignItems: 'center', gap: 6 },
  storeLogoWrap: { width: 60, height: 60, position: 'relative' },
  storeLogo: { width: 60, height: 60, borderRadius: 18, backgroundColor: '#F0EBE5' },
  storeLogoFallback: {
    ...relevo.icone,
    width: 60, height: 60, borderRadius: 18,
    alignItems: 'center', justifyContent: 'center',
  },
  storeDot: {
    position: 'absolute', bottom: -2, right: -2,
    width: 14, height: 14, borderRadius: 7, borderWidth: 2.5, borderColor: '#F5F5F5',
  },
  storeChipName: { fontSize: 11, fontWeight: '700', color: '#4A3828', textAlign: 'center' },

  // ── Feed header ──
  feedHeader: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingTop: 18, paddingBottom: 12, gap: 8,
  },
  feedTitleRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', flex: 1 },
  feedTitle: { fontSize: 18, fontWeight: '900', color: colors.text, letterSpacing: -0.4 },
  feedSub: { fontSize: 12, color: '#9A8880', fontWeight: '600', marginTop: 1 },
  countBadge: { backgroundColor: colors.primary, borderRadius: 10, paddingHorizontal: 9, paddingVertical: 3, minWidth: 26, alignItems: 'center' },
  countText: { fontSize: 12, fontWeight: '800', color: '#fff' },

  // ── Grid de produtos ──
  list: { paddingHorizontal: H_PAD, paddingBottom: 32 },
  gridRow: { gap: GRID_GAP, marginBottom: GRID_GAP },
  card: {
    ...relevo.card, borderRadius: 18,
  },
  cardImgWrap: {
    width: '100%', aspectRatio: 1.15, position: 'relative', backgroundColor: '#F5F0EC',
    borderTopLeftRadius: 17, borderTopRightRadius: 17, overflow: 'hidden',
  },
  cardImg: { width: '100%', height: '100%' },
  cardImgFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFF0EB' },
  closedOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(255,255,255,0.55)', alignItems: 'center', justifyContent: 'center',
  },
  closedText: {
    fontSize: 12, fontWeight: '800', color: '#7A5C4A',
    backgroundColor: 'rgba(255,255,255,0.9)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10, overflow: 'hidden',
  },
  storeTag: {
    position: 'absolute', bottom: 6, left: 6, right: 6,
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 10, paddingHorizontal: 7, paddingVertical: 3,
    alignSelf: 'flex-start', maxWidth: '92%',
  },
  storeTagDot: { width: 5, height: 5, borderRadius: 3, flexShrink: 0 },
  storeTagText: { fontSize: 10, fontWeight: '700', color: '#fff', flexShrink: 1 },

  cardBody: { padding: 10 },
  cardName: { fontSize: 13, fontWeight: '800', color: '#1A0A00', lineHeight: 17, marginBottom: 8, minHeight: 34 },
  cardBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  cardPrice: { fontSize: 15, fontWeight: '900', color: colors.primary, letterSpacing: -0.3, flexShrink: 1 },
  addBtn: {
    ...relevo.botao, borderBottomWidth: 3,
    width: 28, height: 28, borderRadius: 14,
    alignItems: 'center', justifyContent: 'center',
  },

  // ── Empty ──
  empty: { alignItems: 'center', marginTop: 48, paddingHorizontal: 32 },
  emptyIconWrap: {
    ...relevo.icone,
    width: 84, height: 84, borderRadius: 42,
    alignItems: 'center', justifyContent: 'center', marginBottom: 16,
  },
  emptyTitle: { fontSize: 18, fontWeight: '800', color: colors.text, marginBottom: 6 },
  emptySub: { fontSize: 14, color: colors.textMuted, textAlign: 'center', lineHeight: 20 },
})
