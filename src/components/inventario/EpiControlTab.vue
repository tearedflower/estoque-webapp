<script setup>
import { computed, inject, ref, watch } from 'vue'
import { useRoles } from '../../composables/useRoles.js'
import { useItems } from '../../composables/useItems.js'
import { personStatusLabel, usePeople } from '../../composables/usePeople.js'
import { useMovements } from '../../composables/useMovements.js'
import { useEpis } from '../../composables/useEpis.js'
import { useToast } from '../../composables/useToast.js'
import { movementDateFields, todayInputValue } from '../../utils/recentDateTime.js'
import { variationAttributeRows } from '../../utils/attributes.js'
import { matchesSearchTokens, searchTokens } from '../../utils/globalSearch.js'
import { catalogRowsForTarget, createEpiMovementLookup, epiQuantityKey, epiRuleMatchesPerson, epiVariationCa, findEpiAlternativePeriod, matchesAllowedCa, matchesEpiAlternative, matchesHistoricalEpiDelivery, matchesRequiredEpiAttributes } from '../../utils/epiSheet.js'
import AttributeBadges from '../ui/AttributeBadges.vue'
import AppDialog from '../ui/AppDialog.vue'
import AppButton from '../ui/AppButton.vue'
import EpiSheetDialog from './EpiSheetDialog.vue'

defineProps({ canOperate: { type: Boolean, default: false } })

const { items, variations } = useItems()
const { people } = usePeople()
const { roles } = useRoles()
const sectorByRole = computed(() => new Map(roles.value.map(role => [normalize(role.name), role.sector])))
const { movements, addMovementBatch, editMovement } = useMovements()
const { roleRules, activePeriodicities } = useEpis()
const { success, error } = useToast()
const isAdmin = inject('isAdmin')

const search = ref('')
const exportingWorkbook = ref(false)
const statusFilters = ref([])
const controlView = ref('list')
const controlViews = [
  { id: 'list', label: 'Lista' },
  { id: 'roles', label: 'Resumo por cargo' },
  { id: 'people', label: 'Pessoas por cargo' },
  { id: 'pending', label: 'Pendências detalhadas' },
]
const summaryView = computed(() => controlView.value === 'roles' || controlView.value === 'people')
const detailedPendingView = computed(() => controlView.value === 'pending')
const personStatusFilter = ref('ativo')
const currentPage = ref(1)
const pageSize = ref(20)
const historyRecord = ref(null)
const compatibleRecord = ref(null)
const compatibleRows = computed(() => compatibleRecord.value ? targetRows(compatibleRecord.value.rule) : [])
const editingHistoryMovement = ref(null)
const historyEditForm = ref({ qty: '', date: '', docRef: '', note: '' })
const historyEditSaving = ref(false)
const sheetOpen = ref(false)
const totalsOpen = ref(false)
const bulkOpen = ref(false)
const bulkSubmitting = ref(false)
const bulkDeliveryDate = ref(todayInputValue())
const selectedRecordKeys = ref([])
const deliveryRecordKeys = ref([])
const bulkChoices = ref({})
const bulkPickerKey = ref(null)
const bulkPickerSearch = ref('')

const targetTypeLabels = {
  grupo: 'Grupo',
  categoria: 'Categoria',
  subcategoria: 'Subcategoria',
  item: 'Item',
  variacao: 'Variação',
}

const statusConfig = {
  'Prazo a definir': { label: 'Prazo a definir', pill: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' },
  'Sem periodicidade': { label: 'Sem periodicidade', pill: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300' },
  Inativo: { label: 'Inativo — não conta', pill: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300' },
  Pendente: {
    label: 'Pendente',
    pill: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300',
  },
  'Em dia': {
    label: 'Em dia',
    pill: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
  },
  'Programar troca': {
    label: 'Troca em 8–30 dias',
    pill: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
  },
  'Vence em breve': {
    label: 'Vence em breve',
    pill: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-300',
  },
  Vencido: {
    label: 'Vencido',
    pill: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300',
  },
}

const itemById = computed(() => new Map(items.value.map(item => [item.id, item])))
const variationById = computed(() => new Map(variations.value.map(variation => [variation.id, variation])))

function normalize(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

function targetFromRule(rule) {
  return {
    targetType: rule.targetType,
    targetKey: rule.targetKey,
    targetLabel: rule.targetLabel,
    allowedCas: rule.allowedCas,
    alternative: rule.alternative,
    historicalAlternative: rule.historicalAlternative,
    requiredAttributes: rule.requiredAttributes,
  }
}

function targetMatchesMovement(target, movement, includeTransition = false) {
  if (!target || !movement || movement.type !== 'saida') return false
  if (matchesEpiAlternative(target.alternative, movement.variationId, movement.itemId, movement.variationValues, movement.variationExtras)) return true
  if (includeTransition && matchesHistoricalEpiDelivery(target.historicalAlternative, movement)) return true
  if (!matchesAllowedCa(target, movement.variationValues, movement.variationExtras)) return false
  const variation = variationById.value.get(movement.variationId)
  const values = { ...variation?.values, ...movement.variationValues }
  if (!matchesRequiredEpiAttributes(target, values, movement.variationExtras)) return false
  if (target.targetType === 'grupo') return movement.itemGroup === target.targetKey
  if (target.targetType === 'categoria') return `${movement.itemGroup || ''}|${movement.itemCategory || ''}` === target.targetKey
  if (target.targetType === 'subcategoria') return `${movement.itemGroup || ''}|${movement.itemCategory || ''}|${movement.itemSubcategory || ''}` === target.targetKey
  if (target.targetType === 'item') return movement.itemId === target.targetKey
  if (target.targetType === 'variacao') return movement.variationId === target.targetKey
  return false
}

function periodForRule(rule) {
  const days = Number(rule?.days ?? 0)
  if (days === 0) return null
  if (Number.isInteger(days) && days > 0) return { days }
  return activePeriodicities.value.find(period =>
    period.targetType === rule.targetType && period.targetKey === rule.targetKey
  ) || null
}

function addDays(date, days) {
  const next = new Date(date)
  next.setDate(next.getDate() + Number(days || 0))
  return next
}

function formatDate(value) {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '-'
  return date.toLocaleDateString('pt-BR')
}

function epiStatus(record) {
  if (!record.rule.active) return 'Inativo'
  if (record.usedAlternative && !record.period) return 'Prazo a definir'
  if (!record.usedAlternative && Number(record.rule.days) === 0) return 'Sem periodicidade'
  if (!record.movement) return 'Pendente'
  if (!record.dueDate) return 'Em dia'
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const due = new Date(record.dueDate)
  due.setHours(0, 0, 0, 0)
  const daysLeft = Math.ceil((due - today) / 86400000)
  if (daysLeft < 0) return 'Vencido'
  if (daysLeft <= 7) return 'Vence em breve'
  if (daysLeft <= 30) return 'Programar troca'
  return 'Em dia'
}

const personStatusTabs = [
  { id: 'ativo', label: 'Ativas' },
  { id: 'all', label: 'Todas' },
  { id: 'inativo', label: 'Inativas' },
  { id: 'afastado', label: 'Afastadas' },
  { id: 'demitido', label: 'Demitidas' },
]

function readableTargetLabel(rule) {
  const label = String(rule?.targetLabel || rule?.targetKey || '').trim()
  if (!label) return '-'
  const parts = label.split('>').map(part => part.trim()).filter(Boolean)
  return parts[parts.length - 1] || label
}

const catalogRowsByRule = computed(() => new Map(roleRules.value.map(rule => [
  rule, catalogRowsForTarget(items.value, variations.value, rule),
])))
const movementsForPerson = computed(() => createEpiMovementLookup(movements.value))

function targetRows(rule) {
  return catalogRowsByRule.value.get(rule) ?? catalogRowsForTarget(items.value, variations.value, rule)
}

function matchingMovements(personMovements, target, includeTransition = false) {
  return personMovements.filter(movement => targetMatchesMovement(target, movement, includeTransition))
    .sort((a, b) => new Date(b.date) - new Date(a.date))
}

function targetVariationRow(rule) {
  if (rule?.targetType !== 'variacao') return null
  const variation = variations.value.find(row => row.id === rule.targetKey)
  const item = variation ? itemById.value.get(variation.itemId) : null
  return variation && item ? { variation, item } : null
}

const records = computed(() => {
  const rows = []
  for (const person of people.value) {
    const personStatus = person.status || (person.active ? 'ativo' : 'inativo')
    if (personStatusFilter.value !== 'all' && personStatus !== personStatusFilter.value) continue
    const rules = roleRules.value.filter(rule => epiRuleMatchesPerson(rule, person))
    if (!rules.length) continue
    const personMovements = movementsForPerson.value(person)
    for (const rule of rules) {
      if (!targetRows(rule).length) continue
      const target = targetFromRule(rule)
      const movement = matchingMovements(personMovements, target)[0] || null
      const usedAlternative = movement && matchesEpiAlternative(rule.alternative, movement.variationId, movement.itemId, movement.variationValues, movement.variationExtras)
      const period = usedAlternative ? findEpiAlternativePeriod(rule.alternative, activePeriodicities.value) : periodForRule(rule)
      const dueDate = movement && period ? addDays(movement.date, period.days) : null
      const record = { person: { ...person, status: personStatus }, rule, movement, usedAlternative, period, dueDate }
      rows.push({ ...record, status: epiStatus(record) })
    }
  }
  return rows.sort((a, b) =>
    a.person.name.localeCompare(b.person.name, 'pt-BR', { sensitivity: 'base', numeric: true }) ||
    String(a.rule.targetLabel || a.rule.targetKey).localeCompare(String(b.rule.targetLabel || b.rule.targetKey), 'pt-BR', { sensitivity: 'base', numeric: true })
  )
})

const searchedRecords = computed(() => {
  const tokens = searchTokens(search.value)
  if (!tokens.length) return records.value
  return records.value.filter(record => matchesSearchTokens([
    record.person.name,
    record.person.role,
    sectorByRole.value.get(normalize(record.person.role)),
    personStatusLabel(record.person.status),
    record.rule.targetLabel,
    record.rule.targetKey,
    itemById.value.get(record.rule.alternative?.itemId)?.name,
    record.rule.alternative?.ca,
    record.movement?.itemName,
    record.status,
    statusConfig[record.status]?.label,
  ].join(' '), tokens))
})

const statusesByFilter = {
  attention: ['Pendente', 'Programar troca', 'Vence em breve', 'Vencido'],
  ok: ['Em dia'],
  pending: ['Pendente'],
  upcoming: ['Programar troca'],
  soon: ['Vence em breve'],
  expired: ['Vencido'],
  inactive: ['Inativo'],
}


const counts = computed(() => {
  const byStatus = new Map()
  for (const { status } of searchedRecords.value) {
    byStatus.set(status, (byStatus.get(status) || 0) + 1)
  }
  return {
    all: searchedRecords.value.length - (byStatus.get('Inativo') || 0),
    ...Object.fromEntries(Object.entries(statusesByFilter).map(([id, statuses]) => [
      id, statuses.reduce((total, status) => total + (byStatus.get(status) || 0), 0),
    ])),
  }
})

const statusOptions = computed(() => [
  { id: 'all', label: 'Todos', count: counts.value.all },
  { id: 'attention', label: 'Precisam trocar', count: counts.value.attention },
  { id: 'ok', label: 'Em dia', count: counts.value.ok },
  { id: 'pending', label: 'Pendentes', count: counts.value.pending },
  { id: 'upcoming', label: 'Troca em 8–30 dias', count: counts.value.upcoming },
  { id: 'soon', label: 'Vence em breve', count: counts.value.soon },
  { id: 'expired', label: 'Vencidos', count: counts.value.expired },
  { id: 'inactive', label: 'Inativos (não contam)', count: counts.value.inactive },
])
const selectedStatusLabel = computed(() => {
  if (statusFilters.value.length > 1) return `${statusFilters.value.length} selecionados`
  return statusOptions.value.find(option => option.id === (statusFilters.value[0] || 'all'))?.label
})

function toggleStatusFilter(filterId, input) {
  if (filterId === 'all') {
    statusFilters.value = []
    input.checked = true
    return
  }
  statusFilters.value = statusFilters.value.includes(filterId)
    ? statusFilters.value.filter(id => id !== filterId)
    : [...statusFilters.value, filterId]
}

function statusFilterActive(filterId) {
  return filterId === 'all'
    ? statusFilters.value.length === 0
    : statusFilters.value.includes(filterId)
}

const filteredRecords = computed(() => {
  const selectedStatuses = new Set(
    statusFilters.value.flatMap(filterId => statusesByFilter[filterId] || [])
  )
  return searchedRecords.value.filter(record =>
    selectedStatuses.size === 0 ? record.status !== 'Inativo' : selectedStatuses.has(record.status)
  )
})

const roleCollator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true })
function requiresDelivery(record) {
  return statusesByFilter.attention.includes(record.status)
}

const pendingRecords = computed(() => searchedRecords.value
  .filter(requiresDelivery)
  .sort((a, b) => roleCollator.compare(a.person.role || '', b.person.role || '')))
const visibleRecords = computed(() => controlView.value === 'list' ? filteredRecords.value : pendingRecords.value)

const pendingRules = computed(() => [...new Set(pendingRecords.value.map(record => record.rule))])
const pendingEpiInfo = computed(() => new Map(pendingRules.value.map(rule => {
  const candidates = targetRows(rule)
  const exact = targetVariationRow(rule)
  const candidatesCas = rule.allowedCas ?? candidates.map(({ variation }) => epiVariationCa(variation.values, variation.extras))
  const caList = [...new Set(candidatesCas)].filter(Boolean).sort(roleCollator.compare)
  const label = exact?.item.name || readableTargetLabel(rule)
  const model = exact?.variation.values?.Modelo || exact?.variation.extras?.Modelo || ''
  const cas = [...caList, ...(candidatesCas.includes('') ? ['Sem CA'] : [])].join(' / ')
  const unit = [...new Set(candidates.map(({ item }) => item.unit).filter(Boolean))].join(' / ')
  const key = JSON.stringify([rule.targetType, rule.targetKey, cas, unit])
  return [rule, { key, label, model, cas, unit }]
})))

const pendingTotals = computed(() => {
  const people = new Set()
  const equipment = new Map()
  for (const { person, rule } of pendingRecords.value) {
    people.add(person.id)
    const epi = pendingEpiInfo.value.get(rule)
    const key = epiQuantityKey(epi)
    if (!equipment.has(key)) equipment.set(key, { key, label: epi.label, unit: epi.unit, quantity: 0 })
    equipment.get(key).quantity += Number(rule.quantity || 1)
  }
  return {
    people: people.size,
    count: pendingRecords.value.length,
    equipment: [...equipment.values()].sort((a, b) => roleCollator.compare(a.label, b.label)),
  }
})

function summarizePending(records, byPerson) {
  const groups = new Map()
  for (const { person, rule } of records) {
    const roleKey = normalize(person.role)
    const key = byPerson ? person.id : roleKey
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        role: person.role || 'Sem cargo',
        sector: sectorByRole.value.get(roleKey) || '—',
        name: person.name,
        people: new Set(),
        count: 0,
        equipment: new Map(),
      })
    }
    const group = groups.get(key)
    group.people.add(person.id)
    group.count++
    const epi = pendingEpiInfo.value.get(rule)
    if (!group.equipment.has(epi.key)) group.equipment.set(epi.key, { ...epi, quantity: 0 })
    group.equipment.get(epi.key).quantity += Number(rule.quantity || 1)
  }
  return [...groups.values()].map(group => {
    const equipment = [...group.equipment.values()]
    const labelCounts = new Map()
    for (const { label, model } of equipment) {
      const name = JSON.stringify([label, model])
      labelCounts.set(name, (labelCounts.get(name) || 0) + 1)
    }
    return {
      ...group,
      equipment: equipment.map(epi => ({
        ...epi,
        showCa: labelCounts.get(JSON.stringify([epi.label, epi.model])) > 1,
      })),
    }
  })
}

const displayedRows = computed(() => summaryView.value
  ? summarizePending(pendingRecords.value, controlView.value === 'people')
  : visibleRecords.value)
const entryCount = computed(() => displayedRows.value.length)
const totalPages = computed(() => Math.max(1, Math.ceil(entryCount.value / pageSize.value)))
const pageRows = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  return displayedRows.value.slice(start, start + pageSize.value)
})
const pageUnit = computed(() => ({ roles: 'cargos', people: 'pessoas', pending: 'pendências', list: 'registros' })[controlView.value])

async function exportControlWorkbook() {
  if (!visibleRecords.value.length || exportingWorkbook.value) return
  const isList = controlView.value === 'list'
  const rows = visibleRecords.value.map(record => ({ ...record, ...targetVariationRow(record.rule) }))
  const pending = isList ? null : {
    byRole: summarizePending(pendingRecords.value, false),
    byPerson: summarizePending(pendingRecords.value, true),
    details: rows.map(record => ({
      ...record,
      epi: pendingEpiInfo.value.get(record.rule),
      status: statusConfig[record.status].label,
      sector: sectorByRole.value.get(normalize(record.person.role)) || '',
    })),
  }
  exportingWorkbook.value = true
  try {
    const { createEpiListWorkbook, createEpiPendingWorkbook } = await import('../../utils/epiControlWorkbook.js')
    const workbook = isList ? createEpiListWorkbook(rows) : createEpiPendingWorkbook(pending)
    const data = await workbook.xlsx.writeBuffer()
    const url = URL.createObjectURL(new Blob([data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${isList ? 'controle_epis' : 'epis_pendentes'}_${new Date().toISOString().slice(0, 10)}.xlsx`
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch {
    error('Não foi possível exportar a planilha de EPIs.')
  } finally {
    exportingWorkbook.value = false
  }
}

function historyRowsForRecord(record) {
  if (!record) return []
  const target = targetFromRule(record.rule)
  return matchingMovements(movementsForPerson.value(record.person), target, true)
}

const selectedHistoryRows = computed(() => historyRowsForRecord(historyRecord.value))

function movementAttributesText(movement) {
  return [
    ...Object.entries(movement.variationValues || {}).map(([key, value]) => `${key}: ${value}`),
    ...Object.entries(movement.variationExtras || {}).map(([key, value]) => `${key}: ${value}`),
  ].filter(Boolean).join(' / ')
}

function openHistory(record) {
  historyRecord.value = record
  editingHistoryMovement.value = null
}

function closeHistory() {
  historyRecord.value = null
  editingHistoryMovement.value = null
}

function toLocalDateTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

function startHistoryEdit(movement) {
  editingHistoryMovement.value = movement
  historyEditForm.value = {
    qty: movement.qty,
    date: toLocalDateTime(movement.date),
    docRef: movement.docRef || '',
    note: movement.note || '',
  }
}

function cancelHistoryEdit() {
  editingHistoryMovement.value = null
}

async function saveHistoryEdit() {
  const movement = editingHistoryMovement.value
  if (!movement || historyEditSaving.value) return
  const qty = Number(historyEditForm.value.qty)
  const date = new Date(historyEditForm.value.date)
  if (!(qty > 0)) {
    error('Informe uma quantidade maior que zero.')
    return
  }
  if (Number.isNaN(date.getTime())) {
    error('Informe uma data válida.')
    return
  }
  historyEditSaving.value = true
  const variation = variations.value.find(row => row.id === movement.variationId)
  const result = await editMovement(movement.id, {
    qty,
    date: date.toISOString(),
    docRef: historyEditForm.value.docRef.trim(),
    note: historyEditForm.value.note.trim(),
  }, variation)
  historyEditSaving.value = false
  if (!result.ok) {
    error(result.error || 'Não foi possível editar esta retirada.')
    return
  }
  editingHistoryMovement.value = null
  success('Retirada de EPI atualizada.')
}

watch([entryCount, pageSize], () => {
  if (currentPage.value > totalPages.value) currentPage.value = totalPages.value
})

watch([search, statusFilters, personStatusFilter, controlView], () => {
  currentPage.value = 1
})

function recordKey(record) {
  return `${record.person.id}:${record.rule.id}`
}

const selectedRecords = computed(() => {
  const keys = new Set(selectedRecordKeys.value)
  return records.value.filter(record => keys.has(recordKey(record)) &&
    (controlView.value === 'list' || requiresDelivery(record)))
})

const deliveryRecords = computed(() => {
  const keys = new Set(deliveryRecordKeys.value)
  return records.value.filter(record => keys.has(recordKey(record)))
})

const bulkPickerRecord = computed(() => bulkOpen.value
  ? deliveryRecords.value.find(record => recordKey(record) === bulkPickerKey.value)
  : null)
const bulkPickerRows = computed(() => {
  const record = bulkPickerRecord.value
  if (!record) return []
  const tokens = searchTokens(bulkPickerSearch.value)
  return targetRows(record.rule).filter(({ item, variation }) => {
    if (!tokens.length) return true
    const attributes = variationAttributeRows(item, variation).flatMap(({ key, value }) => [key, value])
    return matchesSearchTokens([item.name, ...attributes, epiVariationCa(variation.values, variation.extras)].join(' '), tokens)
  })
})

function openBulkPicker(record) {
  bulkPickerSearch.value = ''
  bulkPickerKey.value = recordKey(record)
}

function hasStockForRecord(variation, record) {
  return variation.stockConfirmed === false || Number(variation.stock || 0) >= Number(record.rule.quantity || 1)
}

function chooseBulkVariation(variation) {
  if (!bulkPickerRecord.value || !hasStockForRecord(variation, bulkPickerRecord.value)) return
  bulkChoices.value[bulkPickerKey.value] = variation.id
  bulkPickerKey.value = null
}

function toggleRecord(record) {
  const key = recordKey(record)
  selectedRecordKeys.value = selectedRecordKeys.value.includes(key)
    ? selectedRecordKeys.value.filter(value => value !== key)
    : [...selectedRecordKeys.value, key]
}

function openBulkDelivery() {
  openDelivery(selectedRecords.value)
}

function openDelivery(recordsToDeliver) {
  if (!recordsToDeliver.length) return
  const choices = { ...bulkChoices.value }
  for (const record of recordsToDeliver) {
    const key = recordKey(record)
    const matches = targetRows(record.rule)
    if (!choices[key] && matches.length === 1) choices[key] = matches[0].variation.id
  }
  bulkChoices.value = choices
  deliveryRecordKeys.value = recordsToDeliver.map(recordKey)
  bulkPickerKey.value = null
  bulkDeliveryDate.value = todayInputValue()
  bulkOpen.value = true
}

function selectedRowForRecord(record) {
  const variationId = bulkChoices.value[recordKey(record)]
  return targetRows(record.rule).find(row => row.variation.id === variationId) || null
}

const bulkValidation = computed(() => {
  if (!deliveryRecords.value.length) return 'Selecione ao menos uma reposição.'
  if (!bulkDeliveryDate.value || bulkDeliveryDate.value > todayInputValue()) return 'Informe uma data de retirada válida.'
  const requestedByVariation = new Map()
  for (const record of deliveryRecords.value) {
    const row = selectedRowForRecord(record)
    if (!row) return `Escolha a variação para ${record.person.name}.`
    const qty = Number(record.rule.quantity || 1)
    requestedByVariation.set(row.variation.id, (requestedByVariation.get(row.variation.id) || 0) + qty)
  }
  for (const [variationId, qty] of requestedByVariation) {
    const variation = variations.value.find(row => row.id === variationId)
    if (variation?.stockConfirmed !== false && Number(variation?.stock || 0) < qty) return 'O estoque não cobre todas as reposições selecionadas.'
  }
  return ''
})

async function submitBulkDelivery() {
  if (bulkValidation.value || bulkSubmitting.value) return
  bulkSubmitting.value = true
  try {
    const lines = deliveryRecords.value.map(record => {
      const { variation, item } = selectedRowForRecord(record)
      return {
        type: 'saida',
        variationId: variation.id,
        itemId: item.id,
        itemName: item.name,
        itemGroup: item.group,
        itemCategory: item.category || '',
        itemSubcategory: item.subcategory || '',
        itemUnit: item.unit,
        variationValues: { ...(variation.values || {}) },
        variationExtras: { ...(variation.extras || {}) },
        qty: Number(record.rule.quantity || 1),
        requestedBy: record.person.name,
        requestedByPersonId: record.person.id,
        destination: 'EPI',
        docRef: 'REPOSICAO EPI',
        note: `Reposição automática: ${readableTargetLabel(record.rule)}`,
      }
    })
    const created = await addMovementBatch('saida', lines, movementDateFields(bulkDeliveryDate.value), `epi_${Date.now()}_${lines.length}`)
    for (const movement of created) {
      const variation = variations.value.find(row => row.id === movement.variationId)
      if (variation) { variation.stock = movement.currentStock ?? movement.stockAfter; variation.stockConfirmed = movement.stockConfirmed !== false }
    }
    success(`${created.length} reposição(ões) de EPI registrada(s).`)
    const completed = new Set(deliveryRecordKeys.value)
    selectedRecordKeys.value = selectedRecordKeys.value.filter(key => !completed.has(key))
    for (const key of completed) delete bulkChoices.value[key]
    bulkOpen.value = false
  } catch (cause) {
    error(cause.message || 'Não foi possível registrar as reposições.')
  } finally {
    bulkSubmitting.value = false
  }
}
</script>

<template>
  <section class="epi-control space-y-4">
    <header class="epi-control-header">
      <div>
        <h1 class="ds-page-title">Controle de EPIs</h1>
        <p class="ds-page-subtitle">Entregas, trocas e vencimentos por pessoa.</p>
      </div>
      <div class="epi-control-actions">
        <AppButton v-if="summaryView" variant="secondary" aria-haspopup="dialog" :disabled="!entryCount" @click="totalsOpen = true">
          Ver totais
        </AppButton>
        <AppButton variant="secondary" :disabled="!visibleRecords.length" :loading="exportingWorkbook" title="Exportar todos os resultados da busca e dos filtros, incluindo outras páginas" @click="exportControlWorkbook">Exportar Excel</AppButton>
        <AppButton variant="primary" @click="sheetOpen = true">Ficha de EPI</AppButton>
      </div>
    </header>

    <nav class="flex flex-wrap items-center gap-2" aria-label="Visualização do controle de EPIs">
      <AppButton
        v-for="view in controlViews"
        :key="view.id"
        :variant="controlView === view.id ? 'primary' : 'secondary'"
        :aria-pressed="controlView === view.id"
        size="sm"
        @click="controlView = view.id"
      >{{ view.label }}</AppButton>
    </nav>

    <div class="epi-control-panel overflow-hidden">
      <div class="epi-control-toolbar">
        <div class="ds-query-bar epi-control-search" role="search" aria-label="Pesquisar controle de EPIs">
          <svg class="h-4 w-4 shrink-0" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path stroke-linecap="round" d="m16 16 4 4" /></svg>
          <input v-model="search" type="search" class="ds-query-input" aria-label="Buscar pessoa, cargo, setor ou EPI" placeholder="Buscar pessoa, cargo, setor ou EPI..." />
        </div>
        <template v-if="controlView === 'list'">
          <AppButton
            class="epi-status-trigger"
            variant="secondary"
            popovertarget="epi-status-options"
            aria-label="Filtrar por situação do EPI"
          >
            <span>Situação<span class="ds-muted"> · {{ selectedStatusLabel }}</span></span>
            <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6" />
            </svg>
          </AppButton>
          <div id="epi-status-options" popover="auto" class="epi-status-options" role="group" aria-label="Situação do EPI">
            <label v-for="option in statusOptions" :key="option.id" class="epi-status-option">
              <input
                type="checkbox"
                :checked="statusFilterActive(option.id)"
                :aria-label="option.label"
                @change="toggleStatusFilter(option.id, $event.target)"
              />
              <span>{{ option.label }}</span>
              <small>{{ option.count }}</small>
            </label>
          </div>
        </template>
        <div class="epi-control-tools">
          <AppButton v-if="canOperate && !summaryView && selectedRecords.length" variant="primary" size="sm" @click="openBulkDelivery">
            Registrar reposições ({{ selectedRecords.length }})
          </AppButton>
          <select v-model="personStatusFilter" class="ds-input epi-control-person-filter" aria-label="Situação da pessoa">
            <option v-for="tab in personStatusTabs" :key="tab.id" :value="tab.id">{{ tab.label }}</option>
          </select>
        </div>
      </div>
      <div class="divide-y divide-gray-100 dark:divide-gray-800">
        <p v-if="!entryCount" class="px-4 py-10 text-center text-sm text-gray-500 dark:text-gray-400">
          {{ controlView === 'list' ? 'Nenhum EPI encontrado para os filtros selecionados.' : 'Nenhum EPI pendente para os filtros selecionados.' }}
        </p>
        <div v-else-if="summaryView" class="overflow-x-auto">
          <table class="epi-summary-table w-full table-fixed text-sm" :aria-label="controlView === 'roles' ? 'Resumo por cargo' : 'Pessoas por cargo'">
            <colgroup>
              <col class="epi-summary-role">
              <col class="epi-summary-sector">
              <col :class="controlView === 'roles' ? 'epi-summary-count' : 'epi-summary-person'">
              <col class="epi-summary-count">
              <col>
            </colgroup>
            <thead>
              <tr class="border-b border-gray-200 bg-gray-50 text-xs uppercase tracking-wider text-gray-500 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-400">
                <th scope="col" class="px-3 py-2 text-left font-semibold">Cargo</th>
                <th scope="col" class="px-3 py-2 text-left font-semibold">Setor</th>
                <th scope="col" class="px-3 py-2 font-semibold" :class="controlView === 'roles' ? 'text-center' : 'text-left'">{{ controlView === 'roles' ? 'Pessoas' : 'Pessoa' }}</th>
                <th scope="col" class="px-3 py-2 text-center font-semibold">Pendências</th>
                <th scope="col" class="px-3 py-2 text-left font-semibold">EPIs e quantidades</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100 dark:divide-gray-800">
              <tr v-for="row in pageRows" :key="row.key" class="align-top">
                <th scope="row" class="px-3 py-2 text-left font-medium">{{ row.role }}</th>
                <td class="px-3 py-2 ds-muted">{{ row.sector }}</td>
                <td class="px-3 py-2" :class="controlView === 'roles' ? 'text-center tabular-nums' : 'font-medium'">
                  {{ controlView === 'roles' ? row.people.size : row.name }}
                </td>
                <td class="px-3 py-2 text-center font-semibold tabular-nums">{{ row.count }}</td>
                <td class="px-3 py-2">
                  <ul class="epi-summary-items">
                    <li v-for="epi in row.equipment" :key="epi.key" class="flex min-w-0 items-baseline gap-2">
                      <span class="epi-summary-quantity">{{ epi.quantity }} {{ epi.unit }}</span>
                      <span class="min-w-0">
                        {{ epi.label }}
                        <span v-if="epi.model || (epi.showCa && epi.cas)" class="block text-xs ds-muted">
                          {{ [epi.model, epi.showCa && epi.cas ? (epi.cas === 'Sem CA' ? epi.cas : `CA ${epi.cas}`) : ''].filter(Boolean).join(' · ') }}
                        </span>
                      </span>
                    </li>
                  </ul>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-else class="overflow-x-auto">
          <table class="w-full min-w-[700px] text-sm" :aria-label="detailedPendingView ? 'Pendências detalhadas' : 'Lista de EPIs'">
            <thead>
              <tr class="border-b border-gray-200 bg-gray-50 text-xs uppercase tracking-wider text-gray-500 dark:border-gray-700 dark:bg-gray-800/60 dark:text-gray-400">
                <th class="px-3 py-2 text-left font-semibold">Pessoa</th>
                <th class="px-3 py-2 text-left font-semibold">EPI e periodicidade</th>
                <template v-if="detailedPendingView">
                  <th class="px-3 py-2 text-left font-semibold">Quantidade</th>
                  <th class="px-3 py-2 text-left font-semibold">CA cadastrado</th>
                  <th class="px-3 py-2 text-left font-semibold">Observação</th>
                </template>
                <th v-else class="px-3 py-2 text-left font-semibold">Motivo de uso</th>
                <th class="px-3 py-2 text-left font-semibold">Situação</th>
                <th class="w-px whitespace-nowrap px-3 py-2 text-center font-semibold">Ações</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100 dark:divide-gray-800">
              <tr
                v-for="record in pageRows"
                :key="recordKey(record)"
                class="hover:bg-gray-50/70 dark:hover:bg-gray-800/40"
                :class="selectedRecordKeys.includes(recordKey(record)) ? 'bg-primary-50/50 dark:bg-primary-900/10' : ''"
              >
                <td class="px-3 py-2">
                  <p class="font-semibold text-gray-900 dark:text-gray-100">{{ record.person.name }}</p>
                  <p class="text-xs text-gray-500 dark:text-gray-400">
                    {{ record.person.role || '-' }}
                    <template v-if="detailedPendingView && sectorByRole.get(normalize(record.person.role))"> · {{ sectorByRole.get(normalize(record.person.role)) }}</template>
                    <span v-if="record.person.status !== 'ativo'"> · {{ personStatusLabel(record.person.status) }}</span>
                  </p>
                </td>
                <td class="px-3 py-2">
                  <template v-if="targetVariationRow(record.rule)">
                    <p class="font-medium text-gray-900 dark:text-gray-100">{{ targetVariationRow(record.rule).item.name }}</p>
                    <AttributeBadges class="mt-1" :item="targetVariationRow(record.rule).item" :variation="targetVariationRow(record.rule).variation" compact />
                  </template>
                  <p v-else class="font-medium text-gray-900 dark:text-gray-100">{{ readableTargetLabel(record.rule) }}</p>
                  <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                    {{ targetTypeLabels[record.rule.targetType] }}<template v-if="record.period"> · troca a cada {{ record.period.days }} dias</template>
                  </p>
                </td>
                <template v-if="detailedPendingView">
                  <td class="whitespace-nowrap px-3 py-2 tabular-nums">{{ record.rule.quantity || 1 }} {{ pendingEpiInfo.get(record.rule).unit }}</td>
                  <td class="px-3 py-2">{{ pendingEpiInfo.get(record.rule).cas || '—' }}</td>
                  <td class="px-3 py-2 whitespace-pre-line">{{ record.rule.observation || '—' }}</td>
                </template>
                <td v-else class="px-3 py-2">
                  <p class="max-w-xs whitespace-pre-line text-sm text-gray-700 dark:text-gray-300">{{ record.rule.usageReason || 'Não informado' }}</p>
                </td>
                <td class="px-3 py-2">
                  <span class="rounded-full px-2 py-1 text-xs font-semibold" :class="statusConfig[record.status].pill">
                    {{ statusConfig[record.status].label }}
                  </span>
                  <p v-if="detailedPendingView && record.dueDate" class="mt-1.5 whitespace-nowrap text-xs text-gray-600 dark:text-gray-300">
                    {{ record.status === 'Vencido' ? 'Venceu em' : 'Vence em' }} <strong>{{ formatDate(record.dueDate) }}</strong>
                  </p>
                  <p v-else-if="!detailedPendingView" class="mt-1.5 text-xs text-gray-600 dark:text-gray-300">
                    Última saída: <strong>{{ formatDate(record.movement?.date) }}</strong>
                    <template v-if="record.dueDate"> · vence: <strong>{{ formatDate(record.dueDate) }}</strong></template>
                    <span v-if="record.usedAlternative" class="mt-0.5 block">{{ record.movement.itemName }}</span>
                  </p>
                </td>
                <td class="px-3 py-2 text-right">
                  <div class="flex flex-nowrap justify-end gap-1.5 whitespace-nowrap">

                    <button type="button" class="inline-flex h-9 items-center rounded-md border border-gray-200 px-2.5 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800 cursor-pointer" aria-haspopup="dialog" @click="compatibleRecord = record">Itens compatíveis</button>
                    <button
                      type="button"
                      class="inline-flex h-9 items-center rounded-md border border-gray-200 px-2.5 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800 cursor-pointer"
                      @click="openHistory(record)"
                    >
                      Histórico
                    </button>
                    <button
                      v-if="canOperate"
                      type="button"
                      class="inline-flex h-9 items-center rounded-md bg-primary-600 px-2.5 text-xs font-semibold text-[var(--ds-primary-text)] transition-colors hover:bg-primary-700 cursor-pointer"
                      @click="openDelivery([record])"
                    >
                      Registrar saida
                    </button>
                    <button
                      v-if="canOperate"
                      type="button"
                      class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border text-xs font-semibold transition-colors"
                      :class="selectedRecordKeys.includes(recordKey(record))
                        ? 'border-primary-500 bg-primary-50 text-primary-700 dark:bg-primary-900/30 dark:text-primary-200'
                        : 'border-gray-200 text-gray-600 hover:border-primary-400 hover:text-primary-700 dark:border-gray-700 dark:text-gray-300 dark:hover:text-primary-300'"
                      :aria-pressed="selectedRecordKeys.includes(recordKey(record))"
                      :aria-label="`${selectedRecordKeys.includes(recordKey(record)) ? 'Desmarcar' : 'Selecionar'} reposição de ${readableTargetLabel(record.rule)} para ${record.person.name}`"
                      :title="selectedRecordKeys.includes(recordKey(record)) ? 'Desmarcar reposição' : 'Selecionar reposição'"
                      @click="toggleRecord(record)"
                    >
                      <svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="12" cy="12" r="9" />
                        <path v-if="selectedRecordKeys.includes(recordKey(record))" stroke-linecap="round" stroke-linejoin="round" d="m8.5 12 2.25 2.25L15.5 9.5" />
                      </svg>
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="entryCount" class="flex items-center justify-between border-t border-gray-200 bg-gray-50/70 px-4 py-3 text-xs text-gray-500 dark:border-gray-700 dark:bg-gray-800/40 dark:text-gray-400">
          <div class="flex items-center gap-2">
            <span>Exibir</span>
            <select v-model.number="pageSize" class="rounded-lg border border-gray-200 bg-white px-2 py-1 dark:border-gray-700 dark:bg-gray-900">
              <option :value="10">10</option>
              <option :value="20">20</option>
              <option :value="40">40</option>
              <option :value="80">80</option>
            </select>
            <span>{{ pageUnit }} por página</span>
            <span>{{ entryCount }} {{ pageUnit }}</span>
          </div>
          <div class="flex items-center gap-1">
            <button type="button" class="rounded-lg px-2 py-1 hover:bg-gray-200 disabled:opacity-40 dark:hover:bg-gray-700" :disabled="currentPage <= 1" @click="currentPage--">Anterior</button>
            <span class="px-2">{{ currentPage }} / {{ totalPages }}</span>
            <button type="button" class="rounded-lg px-2 py-1 hover:bg-gray-200 disabled:opacity-40 dark:hover:bg-gray-700" :disabled="currentPage >= totalPages" @click="currentPage++">Proxima</button>
          </div>
        </div>
      </div>
    </div>

    <AppDialog v-if="totalsOpen" visible aria-label="Total para troca" @close="totalsOpen = false">
      <section class="ds-panel flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden">
        <header class="flex items-start justify-between gap-4 border-b border-[var(--ds-border)] px-5 py-4">
          <div>
            <h2 class="text-lg font-semibold">Total para troca</h2>
            <p class="mt-1 text-sm ds-muted">
              {{ pendingTotals.people }} {{ pendingTotals.people === 1 ? 'pessoa' : 'pessoas' }} ·
              {{ pendingTotals.count }} {{ pendingTotals.count === 1 ? 'pendência' : 'pendências' }}
            </p>
          </div>
          <AppButton variant="ghost" size="icon" aria-label="Fechar totais" @click="totalsOpen = false">×</AppButton>
        </header>
        <div class="min-h-0 overflow-y-auto px-5 pb-3">
          <table class="w-full text-sm" aria-label="Quantidade total por EPI">
            <thead>
              <tr class="border-b border-[var(--ds-border)] text-xs ds-muted">
                <th scope="col" class="py-2 pr-4 text-left font-medium">EPI</th>
                <th scope="col" class="py-2 text-right font-medium">Quantidade</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-[var(--ds-border-subtle)]">
              <tr v-for="epi in pendingTotals.equipment" :key="epi.key">
                <th scope="row" class="py-2 pr-4 text-left font-normal">{{ epi.label }}</th>
                <td class="whitespace-nowrap py-2 text-right font-semibold tabular-nums">{{ epi.quantity }} {{ epi.unit }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </AppDialog>

    <AppDialog v-if="compatibleRecord" visible aria-label="Itens compatíveis com o EPI" @close="compatibleRecord = null">
      <section class="ds-panel flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden">
        <header class="flex items-start justify-between gap-3 border-b border-gray-200 px-5 py-4 dark:border-gray-700">
          <div class="min-w-0"><h2 class="text-lg font-semibold text-gray-900 dark:text-gray-100">Itens compatíveis</h2><p class="mt-1 text-sm text-gray-600 dark:text-gray-300">{{ readableTargetLabel(compatibleRecord.rule) }} · {{ compatibleRecord.person.name }}</p><p class="mt-1 text-xs text-gray-500 dark:text-gray-400">Variações do catálogo que atendem ao vínculo cadastrado · {{ compatibleRecord.rule.quantity }} por entrega</p></div>
          <button type="button" class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800" aria-label="Fechar itens compatíveis" @click="compatibleRecord = null">✕</button>
        </header>
        <div class="min-h-0 overflow-y-auto px-5">
          <p v-if="!compatibleRows.length" class="py-8 text-center text-sm text-gray-500 dark:text-gray-400">Nenhuma variação ativa encontrada para este vínculo.</p>
          <article v-for="{ item, variation } in compatibleRows" :key="variation.id" class="flex items-center justify-between gap-4 border-b border-gray-200 py-4 last:border-b-0 dark:border-gray-700">
            <div class="min-w-0"><h3 class="text-sm font-semibold text-gray-900 dark:text-gray-100">{{ item.name }}</h3><AttributeBadges class="mt-2" :item="item" :variation="variation" compact /></div>
            <div class="shrink-0 text-right"><p class="text-xs text-gray-500 dark:text-gray-400">Estoque</p><p class="mt-1 text-sm font-semibold tabular-nums text-gray-900 dark:text-gray-100">{{ variation.stockConfirmed === false ? 'A confirmar' : `${variation.stock} ${item.unit}` }}</p></div>
          </article>
        </div>
        <footer class="border-t border-gray-200 px-5 py-3 text-xs text-gray-500 dark:border-gray-700 dark:text-gray-400">{{ compatibleRows.length }} {{ compatibleRows.length === 1 ? 'variação' : 'variações' }}</footer>
      </section>
    </AppDialog>

    <AppDialog
      :visible="bulkOpen"
      aria-label="Registrar reposições de EPI"
      :persistent="bulkSubmitting"
      @close="bulkOpen = false"
    >
      <section class="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-900">
        <header class="flex flex-wrap items-start justify-between gap-3 border-b border-gray-200 p-4 dark:border-gray-700">
          <div>
            <h3 class="text-lg font-semibold text-gray-900 dark:text-gray-100">
              {{ deliveryRecords.length === 1 ? 'Registrar saída de EPI' : `Registrar ${deliveryRecords.length} reposições` }}
            </h3>
            <p class="mt-0.5 text-sm text-gray-500 dark:text-gray-400">
              Confirme a variação entregue para cada pessoa. O estoque só será alterado depois da confirmação.
            </p>
          </div>
          <button
            type="button"
            class="rounded-lg px-3 py-2 text-sm font-semibold text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200"
            :disabled="bulkSubmitting"
            @click="bulkOpen = false"
          >
            Fechar
          </button>
        </header>

        <div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          <label class="block max-w-48">
            <span class="ds-label">Data da retirada</span>
            <input v-model="bulkDeliveryDate" :max="todayInputValue()" type="date" class="ds-input w-full" :disabled="bulkSubmitting" required />
          </label>
          <article
            v-for="record in deliveryRecords"
            :key="recordKey(record)"
            class="grid gap-3 rounded-xl border border-gray-200 p-4 dark:border-gray-700 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,1.4fr)_auto] lg:items-center"
          >
            <div>
              <div class="flex flex-wrap items-center gap-2">
                <p class="font-semibold text-gray-900 dark:text-gray-100">{{ record.person.name }}</p>
                <span class="rounded-full px-2 py-0.5 text-xs font-semibold" :class="statusConfig[record.status].pill">
                  {{ statusConfig[record.status].label }}
                </span>
              </div>
              <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {{ record.person.role || 'Sem cargo' }} · {{ readableTargetLabel(record.rule) }}
              </p>
            </div>

            <div class="min-w-0">
              <p class="mb-1 text-xs font-semibold text-gray-600 dark:text-gray-300">Variação entregue</p>
              <button type="button" aria-haspopup="dialog"
                :aria-label="`Escolher variação para ${record.person.name} · ${readableTargetLabel(record.rule)}`"
                class="flex min-h-10 w-full items-center justify-between gap-2 rounded-lg border border-gray-300 px-3 py-2 text-left text-sm hover:border-primary-500 dark:border-gray-600 dark:bg-gray-800 dark:hover:border-primary-400"
                :disabled="bulkSubmitting" @click="openBulkPicker(record)">
                <span class="min-w-0 font-medium">{{ selectedRowForRecord(record)?.item.name || 'Escolher variação' }}</span>
                <span v-if="selectedRowForRecord(record)" class="shrink-0 text-xs font-semibold text-primary-700 dark:text-primary-300">Trocar</span>
                <span v-else aria-hidden="true" class="shrink-0 text-gray-500">›</span>
              </button>
              <AttributeBadges v-if="selectedRowForRecord(record)" class="mt-1.5"
                :item="selectedRowForRecord(record).item" :variation="selectedRowForRecord(record).variation" compact />
            </div>

            <div class="rounded-lg bg-gray-50 px-3 py-2 text-center dark:bg-gray-800/70">
              <p class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">Quantidade</p>
              <p class="mt-0.5 text-lg font-semibold text-gray-900 dark:text-gray-100">{{ Number(record.rule.quantity || 1) }}</p>
            </div>
          </article>
        </div>

        <footer class="flex flex-col gap-3 border-t border-gray-200 bg-gray-50/70 p-4 dark:border-gray-700 dark:bg-gray-800/40 sm:flex-row sm:items-center sm:justify-between">
          <p class="text-sm" :class="bulkValidation ? 'text-red-600 dark:text-red-400' : 'text-gray-500 dark:text-gray-400'">
            {{ bulkValidation || 'Tudo pronto para registrar.' }}
          </p>
          <div class="flex justify-end gap-2">
            <AppButton variant="ghost" :disabled="bulkSubmitting" @click="bulkOpen = false">Cancelar</AppButton>
            <AppButton
              variant="primary"
              :loading="bulkSubmitting"
              :disabled="Boolean(bulkValidation)"
              @click="submitBulkDelivery"
            >
              Confirmar entregas
            </AppButton>
          </div>
        </footer>
      </section>
    </AppDialog>

    <AppDialog v-if="bulkPickerRecord" visible aria-label="Escolher variação entregue" @close="bulkPickerKey = null">
      <section class="ds-panel flex max-h-[82dvh] w-full max-w-2xl flex-col overflow-hidden">
        <header class="flex items-start justify-between gap-3 border-b border-gray-200 p-4 dark:border-gray-700">
          <div class="min-w-0">
            <h3 class="text-lg font-semibold">Escolher variação</h3>
            <p class="text-sm text-gray-500 dark:text-gray-400">{{ bulkPickerRecord.person.name }} · {{ readableTargetLabel(bulkPickerRecord.rule) }}</p>
          </div>
          <AppButton variant="ghost" @click="bulkPickerKey = null">Fechar</AppButton>
        </header>
        <div class="border-b border-gray-200 px-4 py-3 dark:border-gray-700">
          <input v-model="bulkPickerSearch" type="search" class="ds-input w-full" aria-label="Buscar variação"
            placeholder="Buscar por CA, marca, tamanho ou modelo…" autofocus />
        </div>
        <div class="min-h-0 overflow-y-auto px-4">
          <article v-for="{ item, variation } in bulkPickerRows" :key="variation.id"
            class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-b border-gray-200 py-3 last:border-b-0 dark:border-gray-700 sm:grid-cols-[minmax(0,1fr)_6rem_auto]">
            <div class="min-w-0">
              <p class="text-sm font-semibold">{{ item.name }}</p>
              <AttributeBadges class="mt-1" :item="item" :variation="variation" compact />
            </div>
            <div class="text-right text-xs leading-relaxed">
              <p class="text-gray-500 dark:text-gray-400">Estoque</p>
              <p class="font-semibold tabular-nums" :class="{ 'text-red-700 dark:text-red-300': !hasStockForRecord(variation, bulkPickerRecord) }">
                {{ variation.stockConfirmed === false ? 'A confirmar' : `${variation.stock} ${item.unit}` }}
              </p>
            </div>
            <AppButton variant="secondary" class="col-span-2 justify-self-end sm:col-span-1" size="sm"
              :disabled="!hasStockForRecord(variation, bulkPickerRecord)"
              :aria-pressed="bulkChoices[bulkPickerKey] === variation.id" @click="chooseBulkVariation(variation)">
              {{ bulkChoices[bulkPickerKey] === variation.id ? 'Selecionada' : 'Selecionar' }}
            </AppButton>
          </article>
          <p v-if="!bulkPickerRows.length" class="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
            Nenhuma variação encontrada.
          </p>
        </div>
      </section>
    </AppDialog>

    <AppDialog
      v-if="historyRecord"
      visible
      aria-label="Histórico de retirada de EPI"
      :persistent="historyEditSaving"
      @close="closeHistory"
    >
      <section class="flex max-h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-900">
        <header class="flex flex-wrap items-start justify-between gap-3 border-b border-gray-200 p-4 dark:border-gray-700">
          <div>
            <p class="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">Histórico de retirada</p>
            <h3 class="mt-1 text-lg font-semibold text-gray-900 dark:text-gray-100">{{ historyRecord.person.name }}</h3>
            <p class="mt-0.5 text-sm text-gray-500 dark:text-gray-400">{{ readableTargetLabel(historyRecord.rule) }}</p>
          </div>
          <button
            type="button"
            class="rounded-lg px-3 py-2 text-sm font-semibold text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200"
            :disabled="historyEditSaving"
            @click="closeHistory"
          >
            Fechar
          </button>
        </header>

        <div v-if="selectedHistoryRows.length" class="min-h-0 flex-1 overflow-auto">
          <table class="w-full text-sm">
            <thead class="sticky top-0 border-b border-gray-200 bg-gray-50 text-xs uppercase tracking-wider text-gray-500 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400">
              <tr>
                <th class="px-4 py-3 text-left font-semibold">Data</th>
                <th class="px-4 py-3 text-left font-semibold">EPI retirado</th>
                <th class="px-4 py-3 text-center font-semibold">Qtd.</th>
                <th class="px-4 py-3 text-left font-semibold">Destino / Doc</th>
                <th v-if="isAdmin" class="px-4 py-3 text-right font-semibold">Ações</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100 dark:divide-gray-800">
              <template v-for="movement in selectedHistoryRows" :key="movement.id">
                <tr class="hover:bg-gray-50/70 dark:hover:bg-gray-800/40">
                  <td class="px-4 py-3 whitespace-nowrap font-medium text-gray-900 dark:text-gray-100">{{ formatDate(movement.date) }}</td>
                  <td class="px-4 py-3">
                    <p class="font-semibold text-gray-900 dark:text-gray-100">{{ movement.itemName }}</p>
                    <p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{{ movementAttributesText(movement) || 'Sem atributos' }}</p>
                  </td>
                  <td class="px-4 py-3 text-center font-semibold text-red-600 dark:text-red-400">-{{ movement.qty }} {{ movement.itemUnit }}</td>
                  <td class="px-4 py-3 text-gray-600 dark:text-gray-300">
                    <p>{{ movement.destination || '-' }}</p>
                    <p class="text-xs text-gray-500 dark:text-gray-400">{{ movement.docRef || movement.note || '-' }}</p>
                  </td>
                  <td v-if="isAdmin" class="px-4 py-3 text-right">
                    <button
                      type="button"
                      class="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
                      :disabled="historyEditSaving"
                      @click="startHistoryEdit(movement)"
                    >
                      Editar
                    </button>
                  </td>
                </tr>
                <tr v-if="editingHistoryMovement?.id === movement.id" class="bg-primary-50/40 dark:bg-primary-900/10">
                  <td :colspan="isAdmin ? 5 : 4" class="p-4">
                    <form class="grid gap-3 md:grid-cols-[13rem_8rem_1fr_1fr_auto]" @submit.prevent="saveHistoryEdit">
                      <label class="block">
                        <span class="mb-1 block text-xs font-semibold text-gray-600 dark:text-gray-300">Data e hora</span>
                        <input v-model="historyEditForm.date" type="datetime-local" class="ds-input w-full" />
                      </label>
                      <label class="block">
                        <span class="mb-1 block text-xs font-semibold text-gray-600 dark:text-gray-300">Quantidade</span>
                        <input v-model="historyEditForm.qty" type="number" min="0.001" step="any" class="ds-input w-full" />
                      </label>
                      <label class="block">
                        <span class="mb-1 block text-xs font-semibold text-gray-600 dark:text-gray-300">Documento</span>
                        <input v-model="historyEditForm.docRef" type="text" class="ds-input w-full" placeholder="Opcional" />
                      </label>
                      <label class="block">
                        <span class="mb-1 block text-xs font-semibold text-gray-600 dark:text-gray-300">Observação</span>
                        <input v-model="historyEditForm.note" type="text" class="ds-input w-full" placeholder="Opcional" />
                      </label>
                      <div class="flex items-end justify-end gap-2">
                        <AppButton type="button" size="sm" variant="ghost" :disabled="historyEditSaving" @click="cancelHistoryEdit">Cancelar</AppButton>
                        <AppButton type="submit" size="sm" variant="primary" :loading="historyEditSaving">Salvar</AppButton>
                      </div>
                    </form>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
        <div v-else class="p-8 text-center text-sm text-gray-500 dark:text-gray-400">
          Nenhuma retirada registrada para este EPI desta pessoa.
        </div>
      </section>
    </AppDialog>

    <EpiSheetDialog v-if="sheetOpen" :can-operate="canOperate" @close="sheetOpen = false" />
  </section>
</template>

<style scoped>
.epi-control-header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 16px; }
.epi-summary-table { min-width: 50rem; }
.epi-summary-role { width: 14rem; }
.epi-summary-sector { width: 8rem; }
.epi-summary-person { width: 14rem; }
.epi-summary-count { width: 6.5rem; }
.epi-summary-items {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 12rem), 1fr));
  gap: 0.4rem 1rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.epi-summary-quantity {
  min-width: 3.2rem;
  padding: 0.1rem 0.35rem;
  border-radius: 4px;
  background: var(--ds-surface);
  color: var(--ds-text);
  font-size: 0.75rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: center;
  white-space: nowrap;
}
.epi-control-actions, .epi-control-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.epi-control-panel { border: 1px solid var(--ds-border); border-radius: var(--ds-radius-card); background: var(--ds-panel); }
.epi-control-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--ds-border-subtle); }
.epi-control-search { flex: 1 1 20rem; max-width: 31rem; min-width: 0; margin: 0; color: var(--ds-text-muted); }
.epi-control-tools { justify-content: flex-end; max-width: 100%; margin-inline-start: auto; }
.epi-control-person-filter { width: 150px; min-height: 40px; }
.epi-status-trigger { anchor-name: --epi-status-trigger; min-height: 40px; }
.epi-status-options {
  position: fixed;
  inset: auto;
  position-anchor: --epi-status-trigger;
  position-area: bottom span-right;
  position-try-fallbacks: flip-inline, flip-block, flip-inline flip-block;
  width: min(17rem, calc(100vw - 24px));
  max-height: min(23rem, calc(100dvh - 24px));
  margin: 6px 0;
  padding: 4px;
  overflow-y: auto;
  border: 1px solid var(--ds-border);
  border-radius: 8px;
  background: var(--ds-surface);
  color: var(--ds-text);
  box-shadow: var(--ds-shadow-pop);
}
.epi-status-option {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 6px 8px;
  border-radius: 5px;
  cursor: pointer;
  font-size: 13px;
}
.epi-status-option:hover, .epi-status-option:focus-within { background: var(--ds-surface-hover); }
.epi-status-option input { accent-color: var(--ds-active-text); }
.epi-status-option span { flex: 1; }
.epi-status-option small { color: var(--ds-text-subtle); font-variant-numeric: tabular-nums; }
@media (max-width: 640px) {
  .epi-control-actions { width: 100%; }
  .epi-control-actions > * { flex: 1; }
  .epi-control-toolbar { gap: 10px; padding: 12px; }
  .epi-control-search { flex-basis: 100%; max-width: none; }
}
</style>
