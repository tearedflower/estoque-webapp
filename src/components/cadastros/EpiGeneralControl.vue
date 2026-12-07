<script setup>
import { computed, inject, ref } from 'vue'
import { useEpis } from '../../composables/useEpis.js'
import { useItems } from '../../composables/useItems.js'
import { useToast } from '../../composables/useToast.js'
import { canUseEpiAlternative, epiVariationCa, findEpiAlternativePeriod, isEpiCatalogItem } from '../../utils/epiSheet.js'
import { epiPeriodGroups } from '../../utils/epiPeriodGroups.js'
import { epiPeriodCsv } from '../../utils/epiPeriodCsv.js'
import { matchesSearchTokens, normalizeSearchText, searchTokens } from '../../utils/globalSearch.js'
import { variationAttributeRows } from '../../utils/attributes.js'
import AttributeBadges from '../ui/AttributeBadges.vue'
import AppDialog from '../ui/AppDialog.vue'
import EpiVariationChoices from './EpiVariationChoices.vue'

const props = defineProps({ periodicityMode: Boolean })
const emit = defineEmits(['open-role', 'open-periodicity', 'add-periodicity', 'pick-alternative'])
const { roleRules, periodicities, editRoleBatch, editPeriodicity } = useEpis()
const { items, variations } = useItems()
const variationById = computed(() => new Map(variations.value.map(variation => [variation.id, variation])))
const itemById = computed(() => new Map(items.value.map(item => [item.id, item])))
function groupVariation(group) {
  const target = group.catalogPeriod || group.rules[0]
  return target?.targetType === 'variacao' ? variationById.value.get(target.targetKey) : null
}
const { success, error } = useToast()
const isLoggedIn = inject('isLoggedIn')
const canEdit = computed(() => !!isLoggedIn?.value)
const query = ref('')
const filter = ref('all')
const activity = ref('all')
const globalDays = ref('')
const globalOpen = ref(false)
const groupDrafts = ref({})
const roleDrafts = ref({})
const quantityDrafts = ref({})
const roleQuantities = ref({})
const selectedGroupKey = ref(null)
const groupAdjustment = ref('')
const selectedRuleId = ref(null)
const roleQuery = ref('')
const review = ref(null)
const saving = ref(false)
const alternativeScope = ref('')
const alternativeChoice = ref(null)
const catalogDays = ref('')
const approvedCas = ref([])
const reviewVariations = computed(() => variations.value.filter(variation =>
  variation.itemId === review.value?.item?.id && variation.active !== false
))
const groups = computed(() => {
  const byRole = epiPeriodGroups(roleRules.value, items.value)
  const roleTargets = new Set(byRole.map(group => group.key))
  const fromCatalog = periodicities.value.map(period => {
    const itemId = period.targetType === 'item' ? period.targetKey : variationById.value.get(period.targetKey)?.itemId
    const item = itemById.value.get(itemId)
    return {
      key: period.id,
      name: item?.name || period.targetLabel || period.targetKey,
      category: item?.category || '',
      catalogPeriod: period,
      rules: [],
      periods: [{ days: period.days }],
      activeCount: period.active ? 1 : 0,
      inactiveCount: period.active ? 0 : 1,
    }
  }).filter(group => props.periodicityMode || !roleTargets.has(JSON.stringify([
    group.catalogPeriod.targetType, group.catalogPeriod.targetKey,
  ])))
  return [...byRole, ...fromCatalog].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }))
})
const selectedGroup = computed(() => groups.value.find(group => group.key === selectedGroupKey.value))
const selectedItem = computed(() => {
  const group = selectedGroup.value
  if (!group) return null
  const rule = group.rules[0]
  const id = rule?.targetType === 'item' ? rule.targetKey : groupVariation(group)?.itemId
  const item = itemById.value.get(id)
  return item?.active !== false ? item : null
})
const commonCas = computed(() => {
  const rules = selectedGroup.value?.rules || []
  return (rules[0]?.allowedCas || []).filter(ca => ca && rules.every(rule => rule.allowedCas?.includes(ca)))
})
const visibleGroupRules = computed(() => {
  const tokens = searchTokens(roleQuery.value)
  return (selectedGroup.value?.rules ?? []).filter(rule => matchesSearchTokens(rule.roleName, tokens))
})
const sharedAlternative = computed(() => {
  const group = selectedGroup.value
  if (!group?.activeCount) return null
  const counts = new Map()
  for (const rule of group.rules) {
    if (!rule.active || !rule.alternative) continue
    const key = rule.alternative.variationId
    const row = counts.get(key) ?? { alternative: rule.alternative, count: 0 }
    row.count++
    counts.set(key, row)
  }
  return [...counts.values()].find(row => row.count > group.activeCount / 2) ?? null
})
const alternativeRules = computed(() => (selectedGroup.value?.rules || []).filter(rule =>
  rule.active && (!alternativeScope.value || rule.id === alternativeScope.value)))
const chosenAlternative = computed(() => {
  const variation = variationById.value.get(alternativeChoice.value)
  const item = itemById.value.get(variation?.itemId)
  if (!canUseEpiAlternative(selectedItem.value, item, variation)) return null
  return { variationId: variation.id, itemId: item.id, ca: epiVariationCa(variation.values, variation.extras) }
})
const activeRules = computed(() => roleRules.value.filter(rule => rule.active))
const filtered = computed(() => {
  const tokens = searchTokens(query.value)
  return groups.value.filter(group =>
    (activity.value !== 'active' || group.activeCount > 0) &&
    (activity.value !== 'inactive' || group.inactiveCount > 0) &&
    matchesSearchTokens([group.name, group.category, variationSummary(group), ...group.rules.flatMap(rule => [rule.roleName, ...(rule.allowedCas || [])])].join(' '), tokens) &&
    (filter.value !== 'different' || group.different) &&
    (filter.value !== 'without' || group.periods.some(period => period.days === 0))
  )
})
const reportRules = computed(() => filtered.value.flatMap(group => group.rules.filter(rule =>
  activity.value === 'all' || rule.active === (activity.value === 'active')
)))
const reportCatalogPeriods = computed(() => filtered.value.flatMap(group => group.catalogPeriod ? [group.catalogPeriod] : []))

function exportPeriodicities() {
  if (!reportRules.value.length && !reportCatalogPeriods.value.length) return
  const csv = epiPeriodCsv(reportRules.value, items.value, variations.value, periodicities.value, reportCatalogPeriods.value)
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'epis_por_periodicidade.csv'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function equipmentName(group) {
  return group.name.split(' > ').at(-1)
}

function variationSummary(group) {
  const variation = groupVariation(group)
  if (!variation) return ''
  const attributes = variationAttributeRows(itemById.value.get(variation.itemId), variation)
  return attributes.map(({ key, value }) => normalizeSearchText(key) === 'ca' ? `CA ${value}` : value).join(' · ')
}

function activityLabel(group) {
  if (!group.activeCount) return 'Inativo'
  return group.inactiveCount ? `${group.inactiveCount} ${group.inactiveCount === 1 ? 'inativo' : 'inativos'}` : 'Ativo'
}

const periodLabel = days => Number(days) === 0 ? 'Sem controle' : `${days} dias`
const validDays = value => value !== '' && value !== null && value !== undefined && Number.isSafeInteger(Number(value)) && Number(value) >= 0
const groupValue = group => groupDrafts.value[group.key] ?? (group.periods.length === 1 ? group.periods[0].days : '')
const roleValue = rule => roleDrafts.value[rule.id] ?? rule.days
const validQuantity = value => validDays(value) && Number(value) > 0
const quantityValue = group => quantityDrafts.value[group.key] ?? (group.quantities.length === 1 ? group.quantities[0] : '')
const roleQuantity = rule => roleQuantities.value[rule.id] ?? rule.quantity
function alternativeLabel(alternative) {
  if (!alternative) return 'Sem alternativa'
  const name = itemById.value.get(alternative.itemId)?.name || 'EPI alternativo'
  const period = findEpiAlternativePeriod(alternative, periodicities.value)
  return `${name} · CA ${alternative.ca} · ${period ? periodLabel(period.days) : 'prazo a definir'}`
}

function rowAlternative(rule) {
  if (!sharedAlternative.value) return rule.alternative ? alternativeLabel(rule.alternative) : ''
  if (rule.alternative?.variationId === sharedAlternative.value.alternative.variationId) return ''
  return rule.alternative ? alternativeLabel(rule.alternative) : rule.active ? 'Sem alternativa' : ''
}

function valueLabel(field, value, unit = '') {
  if (field === 'alternative') return alternativeLabel(value)
  if (field === 'days') return periodLabel(value)
  if (field === 'active') return value ? 'Ativo' : 'Inativo'
  return `${value} ${unit} por troca`.replace(/ +/g, ' ')
}

function selectAlternativeScope(id = '') {
  alternativeScope.value = id
  const currentIds = new Set(alternativeRules.value.map(rule => rule.alternative?.variationId || ''))
  const [currentId] = currentIds
  alternativeChoice.value = currentIds.size === 1 ? currentId : null
}

function toggleAlternative() {
  groupAdjustment.value = groupAdjustment.value === 'alternative' ? '' : 'alternative'
  if (groupAdjustment.value) selectAlternativeScope()
}

function prepareAlternative() {
  if (!canEdit.value || alternativeChoice.value === null || (alternativeChoice.value && !chosenAlternative.value)) return
  const value = chosenAlternative.value || null
  const rules = alternativeRules.value.filter(rule => (rule.alternative?.variationId ?? null) !== (value?.variationId ?? null))
  if (!rules.length) { success('Os vínculos já usam essa configuração.'); return }
  review.value = {
    title: 'Definir EPI alternativo', field: 'alternative', value,
    groups: [{ ...selectedGroup.value, rules }],
    changes: rules.map(rule => ({
      id: rule.id,
      previousAlternativeVariationId: rule.alternative?.variationId ?? null,
      alternativeVariationId: value?.variationId ?? null,
    })),
  }
}
function prepare(rules, value, title, field = 'days', unit = '') {
  if (!canEdit.value || (field === 'days' && !validDays(value)) || (field === 'quantity' && !validQuantity(value))) return
  value = field === 'active' ? value : Number(value)
  const previous = `previous${field[0].toUpperCase()}${field.slice(1)}`
  const changes = rules.filter(rule => (field === 'active' || rule.active) && rule[field] !== value).map(rule => ({ id: rule.id, [field]: value, [previous]: rule[field] }))
  if (!changes.length) { success('Os vínculos já usam essa configuração.'); return }
  const ids = new Set(changes.map(change => change.id))
  review.value = { title, field, value, unit, changes, groups: groups.value.map(group => ({
    key: group.key, name: group.name, rules: group.rules.filter(rule => ids.has(rule.id)),
  })).filter(group => group.rules.length) }
}
function openGroup(group) {
  groupAdjustment.value = ''
  selectedRuleId.value = null
  roleQuery.value = ''
  selectedGroupKey.value = group.key
  catalogDays.value = group.catalogPeriod?.days ?? ''
}

async function saveCatalogPeriod(changes) {
  const period = selectedGroup.value?.catalogPeriod
  if (!canEdit.value || saving.value || !period) return
  saving.value = true
  try {
    await editPeriodicity(period.id, changes)
    success('Periodicidade atualizada.')
  } catch (cause) {
    error(cause.message || 'Não foi possível atualizar a periodicidade.')
  } finally { saving.value = false }
}
function prepareUseItem(group) {
  const item = selectedItem.value
  if (!canEdit.value || !item) return
  const variation = groupVariation(group)
  const converting = Boolean(variation)
  const available = new Set(variations.value
    .filter(row => row.itemId === item.id && row.active !== false)
    .map(row => epiVariationCa(row.values, row.extras)))
  const currentCas = converting ? [epiVariationCa(variation.values, variation.extras)] : commonCas.value
  approvedCas.value = currentCas.filter(ca => /^\d{1,12}$/.test(ca) && available.has(ca))
  review.value = {
    title: `Definir CAs · ${item.name}`,
    field: 'target',
    item,
    converting,
    changes: group.rules.map(rule => converting
      ? { id: rule.id, previousVariationId: rule.targetKey }
      : { id: rule.id, previousItemId: rule.targetKey, previousAllowedCas: rule.allowedCas ?? null }),
    groups: [group],
  }
}
function toggleApprovedCa(ca) {
  approvedCas.value = approvedCas.value.includes(ca)
    ? approvedCas.value.filter(value => value !== ca)
    : [...approvedCas.value, ca]
}
async function save() {
  if (saving.value || !review.value) return
  const useItem = review.value.field === 'target'
  if (useItem && !approvedCas.value.length) {
    error('Marque pelo menos uma variação com CA.')
    return
  }
  saving.value = true
  try {
    const result = await editRoleBatch(review.value.changes, { useItem, allowedCas: approvedCas.value })
    if (!result.ok) { error(result.error); return }
    for (const change of review.value.changes) { delete roleDrafts.value[change.id]; delete roleQuantities.value[change.id] }
    for (const group of review.value.groups) { delete groupDrafts.value[group.key]; delete quantityDrafts.value[group.key] }
    success(`${review.value.changes.length} vínculo(s) atualizado(s).`)
    if (review.value.converting) selectedGroupKey.value = null
    if (review.value.field === 'alternative') groupAdjustment.value = ''
    globalOpen.value = false
    review.value = null
  } finally { saving.value = false }
}
</script>

<template>
  <section>
    <div class="ds-panel overflow-hidden">
      <div class="flex flex-wrap items-center gap-2 border-b border-gray-200 px-4 py-3 dark:border-gray-700">
        <input v-model="query" type="search" class="ds-input compact-input min-w-0 grow basis-full sm:basis-48 sm:grow-0" aria-label="Buscar EPI ou cargo" placeholder="Buscar EPI ou cargo..." />
        <select v-model="activity" class="ds-input compact-input w-auto" aria-label="Situação dos vínculos">
          <option value="all">Todas as situações</option>
          <option value="active">Ativos</option>
          <option value="inactive">Inativos</option>
        </select>
        <select v-if="periodicityMode" v-model="filter" class="ds-input compact-input w-auto" aria-label="Filtrar periodicidades">
          <option value="all">Todos os prazos</option>
          <option value="different">Prazos diferentes</option>
          <option value="without">Com cargos sem controle</option>
        </select>
        <template v-if="periodicityMode">
          <button type="button" class="period-secondary sm:ml-auto" :disabled="!reportRules.length && !reportCatalogPeriods.length" @click="exportPeriodicities">Exportar periodicidades</button>
          <button v-if="canEdit" type="button" class="period-secondary" aria-haspopup="dialog" :disabled="!activeRules.length" @click="globalOpen = true">Ajustar prazo geral</button>
          <button v-if="canEdit" type="button" class="period-button" aria-haspopup="dialog" @click="emit('add-periodicity')">Adicionar periodicidade</button>
        </template>
      </div>

      <div v-if="filtered.length" aria-hidden="true" class="equipment-grid hidden border-b border-gray-200 bg-gray-50 px-4 py-2.5 text-xs font-medium text-gray-500 dark:border-gray-700 dark:bg-gray-800/50 dark:text-gray-400 sm:grid">
        <span>EPI</span><span>Abrangência</span><span>{{ periodicityMode ? 'Prazo de troca' : 'Quantidade por troca' }}</span><span>Situação</span>
      </div>
      <p v-if="!filtered.length" class="p-8 text-center text-sm text-gray-500 dark:text-gray-400">Nenhum EPI encontrado para os filtros selecionados.</p>
      <article v-for="group in filtered" :key="group.key" class="border-b border-gray-200 last:border-b-0 dark:border-gray-700">
        <button type="button" aria-haspopup="dialog"
          class="equipment-grid equipment-row w-full items-center px-4 py-3 text-left text-sm transition-colors hover:bg-gray-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500 dark:hover:bg-gray-800/60"
          @click="openGroup(group)">
          <span class="equipment-name min-w-0">
            <span class="block font-semibold text-gray-900 dark:text-gray-100">{{ equipmentName(group) }}</span>
            <span v-if="groupVariation(group)" class="mt-0.5 block truncate text-xs text-gray-500 dark:text-gray-400" :title="variationSummary(group)">
              {{ variationSummary(group) || 'Variação' }}
            </span>
          </span>
          <span class="equipment-count tabular-nums text-gray-600 dark:text-gray-300">
            <template v-if="group.catalogPeriod">Catálogo</template>
            <template v-else>{{ group.rules.length }}<span :class="{ 'sm:hidden': !periodicityMode }">{{ group.rules.length === 1 ? ' cargo' : ' cargos' }}</span></template>
          </span>
          <span v-if="periodicityMode" class="equipment-period" :class="group.different ? 'font-medium text-amber-700 dark:text-amber-300' : 'text-gray-600 dark:text-gray-300'">
            {{ group.different ? 'Prazos diferentes' : periodLabel(group.periods[0].days) }}
          </span>
          <span v-else class="equipment-period text-gray-600 dark:text-gray-300">
            {{ group.catalogPeriod ? '—' : group.quantities.length === 1 ? [group.quantities[0], group.unit].filter(Boolean).join(' ') : 'Quantidades diferentes' }}
          </span>
          <span class="equipment-status text-gray-500 dark:text-gray-400">
            <span class="mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle" :class="group.activeCount === 0 ? 'bg-gray-400' : group.inactiveCount ? 'bg-amber-500' : 'bg-emerald-500'"></span>
            {{ activityLabel(group) }}
          </span>
          <svg aria-hidden="true" class="equipment-chevron h-4 w-4 justify-self-end text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="m9 6 6 6-6 6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </article>
    </div>

    <AppDialog v-if="globalOpen" visible aria-label="Ajustar prazo geral" @close="globalOpen = false">
      <form class="ds-panel w-full max-w-md space-y-4 p-5" @submit.prevent="prepare(activeRules, globalDays, 'Aplicar a todos os EPIs')">
        <h2 class="text-lg font-semibold">Ajustar prazo geral</h2>
        <p class="text-sm text-gray-500 dark:text-gray-400">O novo prazo vale para os {{ activeRules.length }} vínculos ativos, inclusive fora dos filtros atuais. Use zero para remover o prazo.</p>
        <label class="block">
          <span class="ds-label">Periodicidade em dias</span>
          <input v-model="globalDays" type="number" min="0" step="1" class="ds-input w-36" placeholder="Ex.: 90" />
        </label>
        <div class="flex justify-end gap-2">
          <button type="button" class="period-secondary" @click="globalOpen = false">Cancelar</button>
          <button type="submit" class="period-button" :disabled="!canEdit || !activeRules.length || !validDays(globalDays)">Revisar alteração geral</button>
        </div>
      </form>
    </AppDialog>

    <AppDialog v-if="selectedGroup" visible :aria-label="selectedGroup.catalogPeriod ? 'Periodicidade no catálogo' : 'Cargos por EPI'" :persistent="saving" @close="selectedGroupKey = null">
      <section class="ds-panel flex max-h-[85dvh] w-full max-w-3xl flex-col overflow-hidden">
        <header class="flex shrink-0 items-start justify-between gap-3 border-b border-gray-200 px-4 py-4 dark:border-gray-700 sm:px-5">
          <div class="min-w-0 space-y-1.5">
            <h2 class="text-xl font-semibold tracking-tight text-gray-900 dark:text-gray-100">{{ equipmentName(selectedGroup) }}</h2>
            <p v-if="equipmentName(selectedGroup) !== selectedGroup.name" class="text-xs text-gray-500 dark:text-gray-400">{{ selectedGroup.name }}</p>
            <AttributeBadges v-if="groupVariation(selectedGroup)" :item="itemById.get(groupVariation(selectedGroup).itemId)" :variation="groupVariation(selectedGroup)" compact />
            <p class="text-xs text-gray-500 dark:text-gray-400">
              <template v-if="selectedGroup.catalogPeriod">{{ selectedGroup.catalogPeriod.targetType === 'variacao' ? 'Variação do catálogo' : 'Catálogo' }}</template>
              <template v-else>{{ selectedGroup.rules.length }} {{ selectedGroup.rules.length === 1 ? 'cargo' : 'cargos' }}</template>
              · {{ activityLabel(selectedGroup) }}
            </p>
          </div>
          <button type="button" class="period-secondary" :disabled="saving" :aria-label="selectedGroup.catalogPeriod ? 'Fechar periodicidade' : 'Fechar cargos'" @click="selectedGroupKey = null">✕</button>
        </header>
        <div v-if="selectedGroup.catalogPeriod && !periodicityMode" class="flex flex-wrap items-center gap-3 p-4 text-sm">
          <span>Prazo de troca · {{ periodLabel(selectedGroup.catalogPeriod.days) }}</span>
          <button type="button" class="period-secondary" @click="emit('open-periodicity')">Ver periodicidades</button>
        </div>
        <form v-else-if="selectedGroup.catalogPeriod" class="flex flex-wrap items-end gap-3 p-4"
          @submit.prevent="validQuantity(catalogDays) && saveCatalogPeriod({ days: Number(catalogDays) })">
          <label>
            <span class="ds-label">Prazo em dias</span>
            <input v-model="catalogDays" type="number" min="1" step="1" class="ds-input compact-input w-24" :disabled="!canEdit || saving" required />
          </label>
          <button v-if="canEdit" type="submit" class="period-button" :disabled="saving || !validQuantity(catalogDays) || Number(catalogDays) === selectedGroup.catalogPeriod.days">Salvar prazo</button>
          <button v-if="canEdit" type="button" class="period-secondary" :disabled="saving" @click="saveCatalogPeriod({ active: !selectedGroup.catalogPeriod.active })">{{ selectedGroup.catalogPeriod.active ? 'Inativar' : 'Ativar' }}</button>
        </form>
        <div v-else class="min-h-0 overflow-y-auto">
          <dl v-if="!periodicityMode && (commonCas.length || sharedAlternative)" class="grid gap-x-5 gap-y-3 border-b border-gray-200 px-4 py-3 dark:border-gray-700 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] sm:px-5">
            <div v-if="commonCas.length" class="min-w-0">
              <dt class="text-xs font-medium text-gray-500 dark:text-gray-400">CAs em comum</dt>
              <dd class="mt-1 flex flex-wrap gap-1">
                <span v-for="ca in commonCas" :key="ca" class="rounded border border-gray-200 px-1.5 py-0.5 text-xs tabular-nums text-gray-800 dark:border-gray-700 dark:text-gray-200">{{ ca }}</span>
              </dd>
            </div>
            <div v-if="sharedAlternative" class="min-w-0">
              <dt class="text-xs font-medium text-gray-500 dark:text-gray-400">
                Alternativa em {{ sharedAlternative.count }} {{ sharedAlternative.count === 1 ? 'cargo' : 'cargos' }}
              </dt>
              <dd class="mt-1 text-sm text-gray-800 dark:text-gray-200">{{ alternativeLabel(sharedAlternative.alternative) }}</dd>
            </div>
          </dl>
          <section class="border-b border-gray-200 bg-gray-50 px-4 py-2.5 dark:border-gray-700 dark:bg-gray-800/40 sm:px-5">
            <div class="flex flex-wrap items-center gap-1.5" aria-label="Ajustes em lote">
              <button v-if="periodicityMode" type="button" class="group-action" :disabled="!canEdit || !selectedGroup.activeCount" :aria-expanded="groupAdjustment === 'days'"
                @click="groupAdjustment = groupAdjustment === 'days' ? '' : 'days'">Alterar prazo</button>
              <template v-else>
              <button type="button" class="group-action" :disabled="!canEdit || !selectedGroup.activeCount" :aria-expanded="groupAdjustment === 'quantity'"
                @click="groupAdjustment = groupAdjustment === 'quantity' ? '' : 'quantity'">Alterar quantidade</button>
              <button v-if="selectedItem" type="button" class="group-action" :disabled="!canEdit"
                :aria-label="groupVariation(selectedGroup) ? 'Usar item em todos os cargos' : 'Definir CAs para todos os cargos'" @click="prepareUseItem(selectedGroup)">
                {{ groupVariation(selectedGroup) ? 'Usar item' : 'Definir CAs' }}
              </button>
              <button v-if="isEpiCatalogItem(selectedItem) || selectedGroup.rules.some(rule => rule.alternative)" type="button" class="group-action"
                :disabled="!canEdit || !selectedGroup.activeCount" :aria-expanded="groupAdjustment === 'alternative'" @click="toggleAlternative">EPI alternativo</button>
              <button type="button" class="group-action ml-auto" :class="{ 'group-action-danger': selectedGroup.activeCount }" :disabled="!canEdit"
                @click="prepare(selectedGroup.rules, !selectedGroup.activeCount, `${selectedGroup.activeCount ? 'Inativar' : 'Ativar'} ${selectedGroup.name}`, 'active')">
                {{ selectedGroup.activeCount ? 'Inativar' : 'Ativar' }} em todos os cargos
              </button>
              </template>
            </div>
            <div v-if="groupAdjustment" class="mt-2 rounded-lg border border-gray-200 bg-white p-3 dark:border-gray-700 dark:bg-gray-900/40">
              <form v-if="groupAdjustment === 'days'" class="flex flex-wrap items-center gap-2"
                @submit.prevent="prepare(selectedGroup.rules, groupValue(selectedGroup), selectedGroup.name)">
                <label for="epi-group-days" class="text-sm">Novo prazo</label>
                <input id="epi-group-days" :value="groupValue(selectedGroup)" type="number" min="0" step="1" class="ds-input compact-input w-20"
                  :aria-label="`Periodicidade de ${selectedGroup.name} em dias`" @input="groupDrafts[selectedGroup.key] = $event.target.value" />
                <span class="text-xs text-gray-500 dark:text-gray-400">dias</span>
                <button type="submit" class="period-button" aria-label="Aplicar aos cargos" :disabled="!canEdit || !validDays(groupValue(selectedGroup))">Revisar prazo</button>
              </form>
              <form v-else-if="groupAdjustment === 'quantity'" class="flex flex-wrap items-center gap-2"
                @submit.prevent="prepare(selectedGroup.rules, quantityValue(selectedGroup), selectedGroup.name, 'quantity', selectedGroup.unit)">
                <label for="epi-group-quantity" class="text-sm">Quantidade por troca para todos</label>
                <input id="epi-group-quantity" :value="quantityValue(selectedGroup)" type="number" min="1" step="1" class="ds-input compact-input w-20"
                  @input="quantityDrafts[selectedGroup.key] = $event.target.value" />
                <span v-if="selectedGroup.unit" class="text-xs text-gray-500 dark:text-gray-400">{{ selectedGroup.unit }}</span>
                <button type="submit" class="period-button" :disabled="!canEdit || !validQuantity(quantityValue(selectedGroup))">Aplicar quantidade</button>
              </form>
              <form v-else class="flex flex-wrap items-end gap-3" @submit.prevent="prepareAlternative">
                <label v-if="selectedGroup.activeCount > 1">
                  <span class="ds-label">Aplicar a</span>
                  <select :value="alternativeScope" class="ds-input" @change="selectAlternativeScope($event.target.value)">
                    <option value="">Todos os cargos ativos</option>
                    <option v-for="rule in selectedGroup.rules.filter(rule => rule.active)" :key="rule.id" :value="rule.id">{{ rule.roleName }}</option>
                  </select>
                </label>
                <button v-if="isEpiCatalogItem(selectedItem)" type="button" class="period-secondary" aria-haspopup="dialog"
                  @click="emit('pick-alternative', selectedItem, chosenAlternative, id => alternativeChoice = id)">Selecionar no catálogo</button>
                <button v-if="alternativeChoice || alternativeRules.some(rule => rule.alternative)" type="button" class="period-secondary"
                  @click="alternativeChoice = ''">Limpar alternativa</button>
                <button type="submit" class="period-button" :disabled="alternativeChoice === null || (!!alternativeChoice && !chosenAlternative)">Revisar alternativa</button>
                <p class="basis-full text-xs text-gray-600 dark:text-gray-300">
                  {{ chosenAlternative ? alternativeLabel(chosenAlternative) : alternativeChoice ? 'Variação indisponível' : alternativeChoice === '' ? 'Sem alternativa selecionada' : 'Os cargos têm alternativas diferentes' }}
                  <button v-if="chosenAlternative" type="button" class="ml-2 font-semibold text-primary-700 hover:underline dark:text-primary-300" @click="emit('open-periodicity')">Ver periodicidades</button>
                </p>
              </form>
              <p v-if="selectedGroup.inactiveCount" class="mt-2 text-xs text-gray-500 dark:text-gray-400">O ajuste se aplica aos vínculos ativos.</p>
            </div>
          </section>
          <div v-if="selectedGroup.rules.length > 8" class="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 px-4 py-2.5 dark:border-gray-700 sm:px-5">
            <label for="epi-group-role-search" class="text-sm font-medium">Cargos vinculados</label>
            <input id="epi-group-role-search" v-model="roleQuery" type="search" class="ds-input compact-input w-full sm:w-56"
              aria-label="Buscar cargo" placeholder="Buscar cargo…" />
          </div>
          <table class="w-full text-sm">
            <thead class="text-left text-xs text-gray-500 dark:text-gray-400">
              <tr>
                <th scope="col" class="px-4 py-2 font-medium sm:px-5">Cargo</th>
                <th v-if="periodicityMode" scope="col" class="px-2 py-2.5 font-medium">Prazo</th>
                <th v-else scope="col" class="px-2 py-2.5 font-medium"><span class="sm:hidden">Qtd.</span><span class="hidden sm:inline">Por troca</span></th>
                <th scope="col" class="px-4 py-2.5"><span class="sr-only">Ajustes</span></th>
              </tr>
            </thead>
            <tbody v-if="!visibleGroupRules.length">
              <tr><td colspan="3" class="px-5 py-6 text-center text-sm text-gray-500 dark:text-gray-400">Nenhum cargo encontrado.</td></tr>
            </tbody>
            <tbody v-for="rule in visibleGroupRules" :key="rule.id">
              <tr class="border-t border-gray-200/80 hover:bg-gray-50 dark:border-gray-700/60 dark:hover:bg-gray-800/40">
                <th scope="row" class="px-4 py-2 text-left font-medium text-gray-900 dark:text-gray-100 sm:px-5">
                  {{ rule.roleName }}
                  <span v-if="!rule.active" class="block text-xs font-normal text-gray-500 dark:text-gray-400">Inativo</span>
                  <span v-if="rowAlternative(rule)" class="block text-xs font-normal text-gray-500 dark:text-gray-400">{{ rowAlternative(rule) }}</span>
                </th>
                <td v-if="periodicityMode" class="whitespace-nowrap px-2 py-2 tabular-nums">{{ periodLabel(rule.days) }}</td>
                <td v-else class="whitespace-nowrap px-2 py-2 tabular-nums">{{ rule.quantity }} {{ selectedGroup.unit }}</td>
                <td class="w-px px-3 py-1 text-right sm:px-5">
                  <button type="button" class="rounded-md px-2 py-1.5 text-xs font-semibold text-primary-700 hover:bg-primary-50 dark:text-primary-300 dark:hover:bg-primary-900/25"
                    :aria-expanded="selectedRuleId === rule.id" @click="selectedRuleId = selectedRuleId === rule.id ? null : rule.id">
                    {{ selectedRuleId === rule.id ? 'Recolher' : 'Ajustar' }}
                  </button>
                </td>
              </tr>
              <tr v-if="selectedRuleId === rule.id" class="bg-gray-50 dark:bg-gray-800/50">
                <td colspan="3" class="px-4 py-3">
                  <div class="flex flex-wrap items-end gap-3">
                    <form v-if="periodicityMode" class="flex items-end gap-2" @submit.prevent="prepare([rule], roleValue(rule), `${selectedGroup.name} · ${rule.roleName}`)">
                      <label>
                        <span class="ds-label">Prazo em dias</span>
                        <input :value="roleValue(rule)" type="number" min="0" step="1" class="ds-input compact-input w-20"
                          :aria-label="`Prazo de ${selectedGroup.name} para ${rule.roleName} em dias`" :disabled="!canEdit || !rule.active" @input="roleDrafts[rule.id] = $event.target.value" />
                      </label>
                      <button type="submit" class="period-secondary" aria-label="Salvar prazo" :disabled="!canEdit || !rule.active || !validDays(roleValue(rule)) || Number(roleValue(rule)) === rule.days">Salvar</button>
                    </form>
                    <template v-else>
                    <form class="flex items-end gap-2" @submit.prevent="prepare([rule], roleQuantity(rule), `${selectedGroup.name} · ${rule.roleName}`, 'quantity', selectedGroup.unit)">
                      <label>
                        <span class="ds-label">Quantidade</span>
                        <input :value="roleQuantity(rule)" type="number" min="1" step="1" class="ds-input compact-input w-20"
                          :aria-label="`Quantidade de ${selectedGroup.name} para ${rule.roleName}`" :disabled="!canEdit || !rule.active" @input="roleQuantities[rule.id] = $event.target.value" />
                      </label>
                      <button type="submit" class="period-secondary" aria-label="Salvar quantidade" :disabled="!canEdit || !rule.active || !validQuantity(roleQuantity(rule)) || Number(roleQuantity(rule)) === rule.quantity">Salvar</button>
                    </form>
                    <button type="button" class="period-secondary" :disabled="!canEdit" @click="prepare([rule], !rule.active, `${rule.active ? 'Inativar' : 'Ativar'} ${selectedGroup.name} · ${rule.roleName}`, 'active')">{{ rule.active ? 'Inativar' : 'Ativar' }}</button>
                    <button type="button" class="period-secondary" @click="emit('open-role', rule.roleName)">Editar por cargo</button>
                    </template>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </AppDialog>

    <AppDialog v-if="review" visible aria-label="Revisar alteração de EPIs" :persistent="saving" @close="review = null">
      <section class="ds-panel flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden">
        <header class="border-b border-gray-200 p-5 dark:border-gray-700"><h2 class="text-lg font-semibold text-gray-900 dark:text-gray-100">{{ review.title }}</h2><p v-if="review.field === 'target'" class="mt-2 text-sm text-gray-600 dark:text-gray-300">{{ review.converting ? 'O vínculo passará a usar o item do catálogo.' : 'A seleção substitui os CAs dos vínculos listados, inclusive os inativos.' }} Marque as variações cujos CAs devem ser aceitos.</p><p v-else class="mt-2 text-sm text-gray-600 dark:text-gray-300">{{ review.changes.length }} vínculo(s) passarão para <strong>{{ valueLabel(review.field, review.value, review.unit) }}</strong>.</p><p v-if="review.field === 'days' && review.value === 0" class="mt-2 text-sm font-semibold text-primary-700 dark:text-primary-300">Esses vínculos ficarão sem prazo de troca.</p><p v-if="review.field === 'active' && !review.value" class="mt-2 text-sm text-gray-600 dark:text-gray-300">O EPI deixará de ser obrigatório nesses cargos e sairá do controle de trocas. Saldos e histórico serão preservados. Você poderá reativar pelo Controle geral.</p><p v-if="review.field === 'active' && review.value" class="mt-2 text-sm text-gray-600 dark:text-gray-300">O EPI voltará a ser obrigatório nesses cargos, com os mesmos prazos, quantidades e motivos de uso.</p></header>
        <div class="min-h-0 space-y-4 overflow-y-auto p-5">
          <EpiVariationChoices v-if="review.item" :item="review.item" :variations="reviewVariations"
            :allowed-cas="approvedCas" :disabled="saving" @toggle-ca="toggleApprovedCa" />
          <div v-for="group in review.groups" :key="group.key">
            <h3 class="font-semibold text-gray-900 dark:text-gray-100">{{ review.item ? 'Cargos afetados' : group.name }}</h3>
            <ul class="mt-2 space-y-1 text-sm text-gray-600 dark:text-gray-300">
              <li v-for="rule in group.rules" :key="rule.id">{{ rule.roleName }}<span v-if="review.item && !rule.active" class="ml-2 text-xs text-gray-500">Inativo</span><template v-if="review.field !== 'target'">: {{ valueLabel(review.field, rule[review.field], review.unit) }} → {{ valueLabel(review.field, review.value, review.unit) }}</template></li>
            </ul>
          </div>
        </div>
        <footer class="flex justify-end gap-2 border-t border-gray-200 p-4 dark:border-gray-700"><button type="button" class="period-secondary" :disabled="saving" @click="review = null">Cancelar</button><button type="button" class="period-button" :disabled="saving || (review.item && !approvedCas.length)" @click="save">{{ saving ? 'Salvando...' : 'Confirmar alteração' }}</button></footer>
      </section>
    </AppDialog>
  </section>
</template>

<style scoped>
.equipment-row {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr) max-content 1rem;
  column-gap: .75rem;
  row-gap: .375rem;
}
.equipment-name { grid-column: 1 / 4; }
.equipment-chevron { grid-column: 4; grid-row: 1; }
.equipment-count, .equipment-period, .equipment-status { font-size: .75rem; }
@media (min-width: 640px) {
  .equipment-grid {
    grid-template-columns: minmax(0, 1fr) 4.5rem 9rem 6rem 1rem;
    gap: 1rem;
  }
  .equipment-name, .equipment-chevron { grid-column: auto; grid-row: auto; }
  .equipment-count, .equipment-period, .equipment-status { font-size: inherit; }
}

.compact-input { min-height: 2.125rem; height: 2.125rem; padding-block: .25rem; }
.period-button, .period-secondary { min-height: 2.125rem; border-radius: var(--ds-radius-md, .5rem); padding: .375rem .75rem; font-size: .875rem; font-weight: 600; cursor: pointer; }
.period-button { background: var(--color-primary-600); color: var(--ds-primary-text); }
.period-secondary { border: 1px solid var(--ds-border); color: var(--ds-text); background: var(--ds-surface); }
.period-button:disabled, .period-secondary:disabled { opacity: .45; cursor: not-allowed; }
.group-action {
  min-height: 2rem;
  border: 1px solid transparent;
  border-radius: var(--ds-radius-md, .5rem);
  padding: .25rem .625rem;
  color: var(--ds-text);
  font-size: .8125rem;
  font-weight: 600;
}
.group-action:hover:not(:disabled),
.group-action[aria-expanded="true"] {
  border-color: var(--ds-border);
  background: var(--ds-surface);
}
.group-action:disabled { opacity: .45; cursor: not-allowed; }
.group-action-danger { color: light-dark(var(--color-red-700), var(--color-red-300)); }
</style>
